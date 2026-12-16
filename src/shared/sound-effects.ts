/**
 * Sound-effect catalog and a local text-to-sound renderer.
 * The renderer is procedural: it maps a description onto layered synthesis so the app
 * can create effects offline. It is not the ElevenLabs model.
 */

export type SoundEffectSource = 'local' | 'elevenlabs' | 'library'
export type SoundEffectModel = 'eleven_text_to_sound_v3' | 'eleven_text_to_sound_v2'

export type SoundEffectRecord = {
  id: string
  prompt: string
  category: string
  durationSec: number
  loop: boolean
  promptInfluence: number
  source: SoundEffectSource
  model: SoundEffectModel | null
  fileName: string
  mime: 'audio/wav' | 'audio/mpeg' | 'audio/ogg' | 'audio/flac'
  favorite: boolean
  plays: number
  createdAt: string
  peaks: number[]
  recipe: string
  title: string
  note: string
  license: string
  sourceName: string
  sourceUrl: string
  remoteId: string
}

export type SoundEffectPreset = {
  id: string
  category: string
  title: string
  prompt: string
  durationSec: number
  loop: boolean
}

export type SoundEffectCategory = {
  id: string
  label: string
  hint: string
}

export type SoundEffectDesk = {
  items: SoundEffectRecord[]
  categories: SoundEffectCategory[]
  presets: SoundEffectPreset[]
  hasElevenLabsKey: boolean
  libraryUpdatedAt: string | null
  libraryCount: number
  autoUpdate: boolean
}

export type SoundLibraryProgress = {
  stage: 'search' | 'download' | 'done' | 'error'
  detail: string
  done: number
  total: number
}

export const SOUND_EFFECT_CATEGORIES: SoundEffectCategory[] = [
  { id: 'animals', label: 'Động vật', hint: 'Gầm, sủa, chim, tiếng thú' },
  { id: 'bass', label: 'Bass', hint: 'Âm trầm, nhịp bass' },
  { id: 'booms', label: 'Nổ', hint: 'Va đập, tiếng nổ' },
  { id: 'braams', label: 'Braam', hint: 'Âm đồng dâng cho trailer' },
  { id: 'brass', label: 'Kèn đồng', hint: 'Kèn ngắn, mạnh' },
  { id: 'cymbals', label: 'Chũm chọe', hint: 'Va kim loại, ngân dài' },
  { id: 'devices', label: 'Thiết bị', hint: 'Click, chuông, máy' },
  { id: 'whoosh', label: 'Vút', hint: 'Lướt gió, chuyển cảnh' },
  { id: 'weather', label: 'Thời tiết', hint: 'Mưa, gió, sấm' },
  { id: 'foley', label: 'Đời thường', hint: 'Bước chân, cửa, lửa' },
  { id: 'magic', label: 'Phép thuật', hint: 'Lấp lánh, năng lượng' },
]

export const SOUND_EFFECT_PRESETS: SoundEffectPreset[] = [
  { id: 'p-click', category: 'devices', title: 'Click nút, ngắn và thân thiện', prompt: 'Create a short, friendly pop sound effect for a button click', durationSec: 1, loop: false },
  { id: 'p-notify', category: 'devices', title: 'Chuông báo nhẹ', prompt: 'Soft notification chime, clean and short', durationSec: 1.6, loop: false },
  { id: 'p-whoosh', category: 'whoosh', title: 'Lướt nhanh khi chuyển cảnh', prompt: 'A sharp, fast cinematic whoosh transition', durationSec: 1, loop: false },
  { id: 'p-riser', category: 'braams', title: 'Riser căng dần', prompt: 'Designed riser that builds suspense and tension', durationSec: 5.2, loop: false },
  { id: 'p-braam', category: 'braams', title: 'Braam trailer', prompt: 'Spacious braam suitable for high-impact movie trailer moments', durationSec: 3, loop: false },
  { id: 'p-boom', category: 'booms', title: 'Va đập mạnh', prompt: 'Deep cinematic boom impact with a short tail', durationSec: 2.2, loop: false },
  { id: 'p-bass', category: 'bass', title: 'Bass trầm', prompt: 'Deep sub bass hit, short and controlled', durationSec: 1.4, loop: false },
  { id: 'p-brass', category: 'brass', title: 'Kèn đồng ngắn', prompt: 'Short brass stab, bold and bright', durationSec: 1.2, loop: false },
  { id: 'p-cymbal', category: 'cymbals', title: 'Chũm chọe ngân', prompt: 'Single cymbal crash with a long shimmering decay', durationSec: 3.4, loop: false },
  { id: 'p-rain', category: 'weather', title: 'Mưa nhẹ trên cửa sổ', prompt: 'Soft rain against a window in a quiet room', durationSec: 8, loop: true },
  { id: 'p-wind', category: 'weather', title: 'Gió đêm', prompt: 'Cold night wind, steady and airy', durationSec: 8, loop: true },
  { id: 'p-thunder', category: 'weather', title: 'Sấm xa', prompt: 'Distant thunder rumble after a flash', durationSec: 4, loop: false },
  { id: 'p-steps', category: 'foley', title: 'Bước chân trên sỏi', prompt: 'Footsteps on gravel approaching slowly', durationSec: 4, loop: false },
  { id: 'p-door', category: 'foley', title: 'Cửa gỗ đóng', prompt: 'Wooden door closes with a solid latch', durationSec: 1.6, loop: false },
  { id: 'p-fire', category: 'foley', title: 'Lửa trại', prompt: 'Campfire crackle, close and warm', durationSec: 6, loop: true },
  { id: 'p-heart', category: 'foley', title: 'Nhịp tim', prompt: 'Calm heartbeat, close and steady', durationSec: 4, loop: true },
  { id: 'p-growl', category: 'animals', title: 'Tiếng gầm thấp', prompt: 'Low animal growl, close and threatening', durationSec: 2.4, loop: false },
  { id: 'p-magic', category: 'magic', title: 'Phép thuật lấp lánh', prompt: 'Magical shimmer rising with sparkling particles', durationSec: 2.8, loop: false },
  { id: 'p-ui', category: 'devices', title: 'Máy quét giao diện', prompt: 'Clean futuristic UI scan with a soft beep', durationSec: 1.8, loop: false },
]

const RECIPE_KEYWORDS: Array<{ id: string; words: string[] }> = [
  { id: 'rain', words: ['rain', 'mưa', 'drizzle'] },
  { id: 'thunder', words: ['thunder', 'sấm', 'storm'] },
  { id: 'wind', words: ['wind', 'gió', 'breeze'] },
  { id: 'fire', words: ['fire', 'lửa', 'crackle', 'campfire'] },
  { id: 'footsteps', words: ['footstep', 'bước chân', 'walk', 'gravel'] },
  { id: 'door', words: ['door', 'cửa', 'latch'] },
  { id: 'heartbeat', words: ['heartbeat', 'nhịp tim', 'heart'] },
  { id: 'whoosh', words: ['whoosh', 'vút', 'swoosh', 'transition', 'chuyển cảnh'] },
  { id: 'riser', words: ['riser', 'build', 'căng', 'suspense'] },
  { id: 'braam', words: ['braam'] },
  { id: 'boom', words: ['boom', 'explosion', 'nổ', 'impact', 'va đập', 'hit'] },
  { id: 'bass', words: ['bass', 'sub'] },
  { id: 'brass', words: ['brass', 'kèn', 'horn'] },
  { id: 'cymbal', words: ['cymbal', 'chũm', 'crash'] },
  { id: 'click', words: ['click', 'button', 'nút', 'pop', 'tap'] },
  { id: 'chime', words: ['chime', 'notification', 'chuông', 'bell', 'ding'] },
  { id: 'device', words: ['ui', 'scan', 'beep', 'máy', 'device', 'computer'] },
  { id: 'animal', words: ['growl', 'gầm', 'animal', 'thú', 'roar', 'dog'] },
  { id: 'magic', words: ['magic', 'phép', 'sparkle', 'lấp lánh', 'shimmer'] },
]

export function foldSoundPrompt(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
}

export function matchSoundRecipe(prompt: string): string {
  const folded = foldSoundPrompt(prompt)
  for (const recipe of RECIPE_KEYWORDS) {
    if (recipe.words.some((word) => folded.includes(foldSoundPrompt(word)))) return recipe.id
  }
  return 'texture'
}

export function categoryForRecipe(recipe: string): string {
  if (recipe === 'animal') return 'animals'
  if (recipe === 'bass') return 'bass'
  if (recipe === 'boom') return 'booms'
  if (recipe === 'braam' || recipe === 'riser') return 'braams'
  if (recipe === 'brass') return 'brass'
  if (recipe === 'cymbal') return 'cymbals'
  if (recipe === 'click' || recipe === 'chime' || recipe === 'device') return 'devices'
  if (recipe === 'whoosh') return 'whoosh'
  if (recipe === 'rain' || recipe === 'wind' || recipe === 'thunder') return 'weather'
  if (recipe === 'footsteps' || recipe === 'door' || recipe === 'fire' || recipe === 'heartbeat') return 'foley'
  if (recipe === 'magic') return 'magic'
  return 'devices'
}

export function recipeLabel(recipe: string): string {
  const labels: Record<string, string> = {
    rain: 'mưa',
    thunder: 'sấm',
    wind: 'gió',
    fire: 'lửa',
    footsteps: 'bước chân',
    door: 'cửa',
    heartbeat: 'nhịp tim',
    whoosh: 'tiếng vút',
    riser: 'riser',
    braam: 'braam',
    boom: 'tiếng nổ',
    bass: 'bass',
    brass: 'kèn đồng',
    cymbal: 'chũm chọe',
    click: 'click',
    chime: 'chuông',
    device: 'thiết bị',
    animal: 'động vật',
    magic: 'phép thuật',
    texture: 'âm nền theo mô tả',
  }
  return labels[recipe] ?? recipe
}

export function autoSoundDuration(prompt: string, recipe = matchSoundRecipe(prompt)): number {
  if (recipe === 'click') return 0.8
  if (recipe === 'chime' || recipe === 'device') return 1.6
  if (recipe === 'whoosh' || recipe === 'brass' || recipe === 'bass') return 1.4
  if (recipe === 'door') return 1.5
  if (recipe === 'boom' || recipe === 'animal') return 2.2
  if (recipe === 'braam' || recipe === 'cymbal' || recipe === 'magic') return 3
  if (recipe === 'thunder' || recipe === 'footsteps' || recipe === 'heartbeat') return 4
  if (recipe === 'riser') return 5
  if (recipe === 'rain' || recipe === 'wind' || recipe === 'fire') return 8
  return /\b(loop|ambient|nền|liên tục)\b/i.test(prompt) ? 8 : 2.5
}

export function clampSoundDuration(value: number): number {
  if (!Number.isFinite(value)) return 2.5
  return Math.min(30, Math.max(0.5, Math.round(value * 10) / 10))
}

export function clampPromptInfluence(value: number): number {
  if (!Number.isFinite(value)) return 0.3
  return Math.min(1, Math.max(0, value))
}

function hashSeed(text: string): number {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function rngFrom(seed: number): () => number {
  let state = seed || 1
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

type Voice = { left: Float32Array; right: Float32Array; rate: number }

function add(voice: Voice, index: number, sample: number, pan = 0): void {
  if (index < 0 || index >= voice.left.length) return
  const left = Math.cos(((pan + 1) * Math.PI) / 4)
  const right = Math.sin(((pan + 1) * Math.PI) / 4)
  voice.left[index] += sample * left
  voice.right[index] += sample * right
}

function noiseBurst(
  voice: Voice,
  start: number,
  length: number,
  amp: number,
  rng: () => number,
  tone: number,
  pan = 0,
): void {
  let low = 0
  const coeff = Math.min(0.95, Math.max(0.02, tone))
  for (let i = 0; i < length; i++) {
    const env = Math.sin((i / length) * Math.PI)
    low += coeff * (rng() * 2 - 1 - low)
    add(voice, start + i, low * env * amp, pan)
  }
}

function tone(
  voice: Voice,
  start: number,
  length: number,
  freq: number,
  amp: number,
  decay: number,
  pan = 0,
  slide = 0,
): void {
  for (let i = 0; i < length; i++) {
    const t = i / voice.rate
    const env = Math.exp(-t * decay)
    const hz = freq + slide * t
    add(voice, start + i, Math.sin(2 * Math.PI * hz * t) * env * amp, pan)
  }
}

function renderRecipe(voice: Voice, recipe: string, rng: () => number, influence: number): void {
  const n = voice.left.length
  const rate = voice.rate
  const loose = 1 - influence
  if (recipe === 'click') {
    noiseBurst(voice, 0, Math.floor(rate * 0.03), 0.7, rng, 0.7)
    tone(voice, 0, Math.floor(rate * 0.12), 1680 + rng() * 200, 0.45, 28)
    return
  }
  if (recipe === 'chime') {
    tone(voice, 0, n, 880, 0.35, 2.4)
    tone(voice, Math.floor(rate * 0.08), n, 1320, 0.22, 2.1, 0.2)
    tone(voice, Math.floor(rate * 0.16), n, 1760, 0.12, 1.8, -0.2)
    return
  }
  if (recipe === 'whoosh') {
    let low = 0
    for (let i = 0; i < n; i++) {
      const x = i / n
      const env = Math.sin(x * Math.PI) ** 1.2
      const coeff = 0.08 + x * 0.55
      low += coeff * (rng() * 2 - 1 - low)
      add(voice, i, low * env * 0.9, (x - 0.5) * 1.2)
    }
    return
  }
  if (recipe === 'boom' || recipe === 'bass') {
    const freq = recipe === 'bass' ? 48 : 72
    tone(voice, 0, n, freq, 0.95, recipe === 'bass' ? 4 : 2.2, 0, recipe === 'bass' ? 0 : -18)
    noiseBurst(voice, 0, Math.floor(rate * 0.08), 0.55, rng, 0.25)
    return
  }
  if (recipe === 'braam' || recipe === 'brass') {
    const attack = recipe === 'brass' ? 0.04 : 0.35
    for (let i = 0; i < n; i++) {
      const t = i / rate
      const x = i / n
      const env = x < attack ? x / attack : Math.exp(-(x - attack) * (recipe === 'brass' ? 3.2 : 1.1))
      const sample =
        Math.sin(2 * Math.PI * 55 * t) * 0.45 +
        Math.sin(2 * Math.PI * 82.5 * t) * 0.28 +
        Math.sin(2 * Math.PI * 110 * t) * 0.16
      add(voice, i, sample * env * 0.8, Math.sin(t * 0.7) * 0.25)
    }
    return
  }
  if (recipe === 'cymbal') {
    let high = 0
    for (let i = 0; i < n; i++) {
      const t = i / rate
      const env = Math.exp(-t * 1.1)
      const white = rng() * 2 - 1
      high = white - high * 0.2
      add(voice, i, high * env * 0.35, (rng() - 0.5) * 0.6)
    }
    return
  }
  if (recipe === 'rain' || recipe === 'fire') {
    let bed = 0
    for (let i = 0; i < n; i++) {
      bed += 0.04 * (rng() * 2 - 1 - bed)
      add(voice, i, bed * (recipe === 'rain' ? 0.18 : 0.08), 0)
      const chance = recipe === 'rain' ? 0.012 : 0.008
      if (rng() < chance) {
        const len = Math.floor(rate * (recipe === 'rain' ? 0.012 : 0.02))
        noiseBurst(voice, i, len, recipe === 'rain' ? 0.45 : 0.55, rng, recipe === 'rain' ? 0.85 : 0.4, rng() * 1.4 - 0.7)
      }
    }
    return
  }
  if (recipe === 'wind') {
    let low = 0
    for (let i = 0; i < n; i++) {
      const t = i / rate
      low += 0.03 * (rng() * 2 - 1 - low)
      const swell = 0.45 + 0.35 * Math.sin(t * 0.7) + 0.15 * Math.sin(t * 1.7)
      add(voice, i, low * swell * 0.8, Math.sin(t * 0.3) * 0.4)
    }
    return
  }
  if (recipe === 'thunder') {
    let low = 0
    for (let i = 0; i < n; i++) {
      const t = i / rate
      low += 0.02 * (rng() * 2 - 1 - low)
      const env = Math.min(1, t * 8) * Math.exp(-t * 0.7)
      add(voice, i, low * env * 1.1, 0)
    }
    noiseBurst(voice, 0, Math.floor(rate * 0.05), 0.4, rng, 0.5)
    return
  }
  if (recipe === 'footsteps') {
    const step = Math.floor(rate * (0.42 + rng() * 0.08))
    for (let at = Math.floor(rate * 0.05); at < n - rate * 0.1; at += step) {
      noiseBurst(voice, at, Math.floor(rate * 0.07), 0.55, rng, 0.35, rng() > 0.5 ? 0.25 : -0.25)
      tone(voice, at, Math.floor(rate * 0.08), 90, 0.25, 30)
    }
    return
  }
  if (recipe === 'door') {
    noiseBurst(voice, 0, Math.floor(rate * 0.25), 0.25, rng, 0.2)
    tone(voice, Math.floor(rate * 0.18), Math.floor(rate * 0.4), 70, 0.7, 8)
    noiseBurst(voice, Math.floor(rate * 0.2), Math.floor(rate * 0.08), 0.6, rng, 0.45)
    return
  }
  if (recipe === 'heartbeat') {
    const beat = Math.floor(rate * 0.85)
    for (let at = 0; at < n; at += beat) {
      tone(voice, at, Math.floor(rate * 0.18), 58, 0.8, 18)
      tone(voice, at + Math.floor(rate * 0.16), Math.floor(rate * 0.16), 52, 0.55, 20)
    }
    return
  }
  if (recipe === 'riser') {
    let low = 0
    for (let i = 0; i < n; i++) {
      const x = i / n
      const t = i / rate
      low += (0.05 + x * 0.4) * (rng() * 2 - 1 - low)
      const toneSample = Math.sin(2 * Math.PI * (80 + x * 420) * t)
      add(voice, i, (low * 0.45 + toneSample * 0.25) * x * x, 0)
    }
    return
  }
  if (recipe === 'animal') {
    for (let i = 0; i < n; i++) {
      const t = i / rate
      const x = i / n
      const env = Math.sin(x * Math.PI)
      const growl = Math.sin(2 * Math.PI * (70 + Math.sin(t * 18) * 8) * t)
      add(voice, i, (growl * 0.45 + (rng() * 2 - 1) * 0.08) * env, 0)
    }
    return
  }
  if (recipe === 'magic' || recipe === 'device') {
    const notes = recipe === 'magic' ? [523, 659, 784, 1046, 1318] : [740, 988, 740]
    notes.forEach((freq, index) => {
      const start = Math.floor((index / notes.length) * n * 0.7)
      tone(voice, start, Math.floor(rate * 0.45), freq, 0.22, 4, index % 2 === 0 ? -0.3 : 0.3)
    })
    return
  }
  let low = 0
  const base = 90 + rng() * 180
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const x = i / n
    low += (0.05 + loose * 0.08) * (rng() * 2 - 1 - low)
    const env = Math.sin(Math.min(1, x * 4) * Math.PI * 0.5) * Math.exp(-x * (1.2 + influence))
    const sample = low * 0.5 + Math.sin(2 * Math.PI * base * t) * 0.25
    add(voice, i, sample * env, Math.sin(t) * loose * 0.4)
  }
}

function fadeEdges(voice: Voice, loop: boolean): void {
  const fade = Math.min(Math.floor(voice.rate * 0.02), Math.floor(voice.left.length / 8))
  const n = voice.left.length
  for (let i = 0; i < fade; i++) {
    const g = i / fade
    voice.left[i] *= g
    voice.right[i] *= g
    if (!loop) {
      voice.left[n - 1 - i] *= g
      voice.right[n - 1 - i] *= g
    }
  }
  if (!loop) return
  const cross = Math.min(Math.floor(voice.rate * 0.08), Math.floor(n / 6))
  for (let i = 0; i < cross; i++) {
    const g = i / cross
    const tail = n - cross + i
    voice.left[i] = voice.left[i] * g + voice.left[tail] * (1 - g)
    voice.right[i] = voice.right[i] * g + voice.right[tail] * (1 - g)
  }
}

function normalize(voice: Voice): void {
  let peak = 0
  for (let i = 0; i < voice.left.length; i++) {
    peak = Math.max(peak, Math.abs(voice.left[i]), Math.abs(voice.right[i]))
  }
  if (peak < 1e-5) return
  const gain = 0.89 / peak
  for (let i = 0; i < voice.left.length; i++) {
    voice.left[i] *= gain
    voice.right[i] *= gain
  }
}

export function waveformPeaks(left: Float32Array, right: Float32Array, bins = 72): number[] {
  const peaks = new Array<number>(bins).fill(0)
  const n = left.length
  for (let i = 0; i < n; i++) {
    const bin = Math.min(bins - 1, Math.floor((i / n) * bins))
    peaks[bin] = Math.max(peaks[bin], Math.abs(left[i]), Math.abs(right[i]))
  }
  const top = Math.max(...peaks, 0.001)
  return peaks.map((value) => Math.round((value / top) * 100) / 100)
}

export function encodeStereoWav(left: Float32Array, right: Float32Array, sampleRate: number): Uint8Array {
  const frames = left.length
  const bytes = new Uint8Array(44 + frames * 4)
  const view = new DataView(bytes.buffer)
  const write = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i)
  }
  write(0, 'RIFF')
  view.setUint32(4, 36 + frames * 4, true)
  write(8, 'WAVE')
  write(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 2, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 4, true)
  view.setUint16(32, 4, true)
  view.setUint16(34, 16, true)
  write(36, 'data')
  view.setUint32(40, frames * 4, true)
  let offset = 44
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]))
    const r = Math.max(-1, Math.min(1, right[i]))
    view.setInt16(offset, l < 0 ? l * 32768 : l * 32767, true)
    view.setInt16(offset + 2, r < 0 ? r * 32768 : r * 32767, true)
    offset += 4
  }
  return bytes
}

export function renderLocalSoundEffect(input: {
  prompt: string
  durationSec: number
  loop: boolean
  promptInfluence: number
  seed?: number
}): { wav: Uint8Array; durationSec: number; recipe: string; peaks: number[]; sampleRate: number } {
  const recipe = matchSoundRecipe(input.prompt)
  const durationSec = clampSoundDuration(input.durationSec)
  const sampleRate = 44100
  const frames = Math.max(1, Math.round(durationSec * sampleRate))
  const voice: Voice = { left: new Float32Array(frames), right: new Float32Array(frames), rate: sampleRate }
  const seed = input.seed ?? hashSeed(`${input.prompt}|${durationSec}|${input.loop}`)
  renderRecipe(voice, recipe, rngFrom(seed), clampPromptInfluence(input.promptInfluence))
  fadeEdges(voice, input.loop)
  normalize(voice)
  return {
    wav: encodeStereoWav(voice.left, voice.right, sampleRate),
    durationSec,
    recipe,
    peaks: waveformPeaks(voice.left, voice.right),
    sampleRate,
  }
}

export function soundEffectFileName(now: Date, ext: 'wav' | 'mp3'): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `Sound_Effect_${stamp}.${ext}`
}
