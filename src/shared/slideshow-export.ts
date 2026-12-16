import { normalizeJapaneseScriptChars, splitJapaneseSentences } from './japanese-voice-tts'
export type SlideshowAspect = '16:9' | '9:16' | '1:1'
export type SlideshowResolution = '1080' | '2k' | '4k'

export const SLIDESHOW_ASPECTS: Record<SlideshowAspect, { label: string }> = {
  '16:9': { label: '16:9 ngang (YouTube)' },
  '9:16': { label: '9:16 dọc (Shorts/Reels)' },
  '1:1': { label: '1:1 vuông' },
}

export const SLIDESHOW_RESOLUTIONS: Record<
  SlideshowResolution,
  { shortSide: number; preset: string; crf: number; label: string }
> = {
  '1080': { shortSide: 1080, preset: 'medium', crf: 20, label: '1080p' },
  '2k': { shortSide: 1440, preset: 'medium', crf: 18, label: '2K' },
  '4k': { shortSide: 2160, preset: 'medium', crf: 17, label: '4K' },
}

export const SLIDESHOW_XFADE_MAX = 48
export const SLIDESHOW_FADE_SEC = 0.5

export const SLIDESHOW_SPEEDS = [0.75, 1, 1.25, 1.5] as const
export const SLIDESHOW_SPEED_MIN = 0.25
export const SLIDESHOW_SPEED_MAX = 3

export const SLIDESHOW_FONT_MIN = 48
export const SLIDESHOW_FONT_MAX = 120
export const SLIDESHOW_FONT_DEFAULT = 88

export type SlideshowSubPreset = 'gold-white' | 'gold-outline' | 'white-outline'

export type SlideshowSubStyle = {
  preset: SlideshowSubPreset
  textColor: string
  boxEnabled: boolean
  boxColor: string
  boxPad: number
  boxOpacity: number
  outlineColor: string
  outlineWidth: number
}

type SlideshowSubPresetFields = Omit<SlideshowSubStyle, 'preset'> & { label: string }

export const SLIDESHOW_SUB_PRESETS: Record<SlideshowSubPreset, SlideshowSubPresetFields> = {
  'gold-white': {
    label: 'Vàng + nét đen + nền sáng',
    textColor: '#E8B000',
    boxEnabled: true,
    boxColor: '#F2F2F2',
    boxPad: 8,
    boxOpacity: 88,
    outlineColor: '#111111',
    outlineWidth: 7,
  },
  'gold-outline': {
    label: 'Vàng + nét đen (không nền)',
    textColor: '#FFD533',
    boxEnabled: false,
    boxColor: '#F2F2F2',
    boxPad: 8,
    boxOpacity: 80,
    outlineColor: '#111111',
    outlineWidth: 8,
  },
  'white-outline': {
    label: 'Trắng + nét đen (không nền)',
    textColor: '#FFFFFF',
    boxEnabled: false,
    boxColor: '#F2F2F2',
    boxPad: 8,
    boxOpacity: 70,
    outlineColor: '#111111',
    outlineWidth: 7,
  },
}

export function defaultSlideshowSubStyle(): SlideshowSubStyle {
  const preset = SLIDESHOW_SUB_PRESETS['gold-outline']
  return {
    preset: 'gold-outline',
    textColor: preset.textColor,
    boxEnabled: preset.boxEnabled,
    boxColor: preset.boxColor,
    boxPad: preset.boxPad,
    boxOpacity: preset.boxOpacity,
    outlineColor: preset.outlineColor,
    outlineWidth: preset.outlineWidth,
  }
}

export function clampSubBoxPad(value: number): number {
  if (!Number.isFinite(value)) return 10
  return Math.max(1, Math.min(100, Math.round(value)))
}

export function clampSubOutlineWidth(value: number): number {
  if (!Number.isFinite(value)) return 6
  return Math.max(1, Math.min(100, Math.round(value)))
}

export function clampSubBoxOpacity(value: number): number {
  if (!Number.isFinite(value)) return 92
  return Math.max(1, Math.min(100, Math.round(value)))
}

export function hexToAssColor(hex: string, opacityPct = 100): string {
  const raw = hex.trim().replace('#', '')
  const full =
    raw.length === 3
      ? raw
          .split('')
          .map((char) => `${char}${char}`)
          .join('')
      : raw.padEnd(6, '0').slice(0, 6)
  const red = full.slice(0, 2)
  const green = full.slice(2, 4)
  const blue = full.slice(4, 6)
  const opaque = Math.max(0, Math.min(100, opacityPct))
  const alpha = Math.round(((100 - opaque) / 100) * 255)
    .toString(16)
    .padStart(2, '0')
  return `&H${alpha}${blue}${green}${red}`.toUpperCase()
}

/** Override tags use &HBBGGRR& (no alpha) so libass/VSFilter apply the real stroke color. */
export function hexToAssOverride(hex: string): string {
  return `${hexToAssColor(hex, 100).replace(/^&H00/i, '&H')}&`
}

export function hexToRgba(hex: string, opacityPct = 100): string {
  const raw = hex.trim().replace('#', '').padEnd(6, '0').slice(0, 6)
  const red = Number.parseInt(raw.slice(0, 2), 16)
  const green = Number.parseInt(raw.slice(2, 4), 16)
  const blue = Number.parseInt(raw.slice(4, 6), 16)
  const alpha = Math.max(0, Math.min(1, opacityPct / 100))
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`
}

export function parseSlideshowSubStyle(value: unknown): SlideshowSubStyle {
  const fallback = defaultSlideshowSubStyle()
  if (!value || typeof value !== 'object') return fallback
  const body = value as Record<string, unknown>
  const preset: SlideshowSubPreset =
    body.preset === 'gold-white' || body.preset === 'white-outline' ? body.preset : 'gold-outline'
  const fromPreset = SLIDESHOW_SUB_PRESETS[preset]
  const color = (input: unknown, backup: string) => {
    const text = typeof input === 'string' ? input.trim() : ''
    if (/^#[0-9a-fA-F]{6}$/.test(text)) return text.toUpperCase()
    if (/^[0-9a-fA-F]{6}$/.test(text)) return `#${text.toUpperCase()}`
    return backup
  }
  return {
    preset,
    textColor: color(body.textColor, fromPreset.textColor),
    boxEnabled: body.boxEnabled === undefined ? fromPreset.boxEnabled : body.boxEnabled !== false,
    boxColor: color(body.boxColor, fromPreset.boxColor),
    boxPad: clampSubBoxPad(Number(body.boxPad ?? fromPreset.boxPad)),
    boxOpacity: clampSubBoxOpacity(Number(body.boxOpacity ?? fromPreset.boxOpacity)),
    outlineColor: color(body.outlineColor, fromPreset.outlineColor),
    outlineWidth: clampSubOutlineWidth(Number(body.outlineWidth ?? fromPreset.outlineWidth)),
  }
}

export type SlideshowExportProgress = {
  stage: 'probe' | 'slides' | 'subs' | 'encode' | 'done'
  current: number
  total: number
  detail: string
  percent: number
}

export type SlideshowExportInput = {
  audioPath: string
  imagePaths: string[]
  script: string
  subtitlesEnabled: boolean
  fontSize: number
  speed: number
  resolution: SlideshowResolution
  aspect: SlideshowAspect
  outputDir?: string
  subStyle?: SlideshowSubStyle
}

export type SlideshowExportResult = {
  filePath: string
  fileName: string
  durationMs: number
  imageCount: number
  cueCount: number
  width: number
  height: number
}

export type SlideshowRecentAudio = {
  filePath: string
  fileName: string
  durationMs: number
  script: string
  jobId: string | null
}

export function parseSlideshowResolution(value: unknown): SlideshowResolution {
  if (value === '2k' || value === '4k' || value === '1080') return value
  if (value === 'high') return '2k'
  return '1080'
}

export function slideshowFrameSize(
  aspect: SlideshowAspect,
  resolution: SlideshowResolution,
): { width: number; height: number } {
  const short = SLIDESHOW_RESOLUTIONS[resolution].shortSide
  if (aspect === '16:9') return { width: Math.round((short * 16) / 9), height: short }
  if (aspect === '9:16') return { width: short, height: Math.round((short * 16) / 9) }
  return { width: short, height: short }
}

export function clampSlideshowFontSize(value: number): number {
  if (!Number.isFinite(value)) return SLIDESHOW_FONT_DEFAULT
  return Math.max(SLIDESHOW_FONT_MIN, Math.min(SLIDESHOW_FONT_MAX, Math.round(value)))
}

export function clampSlideshowSpeed(value: number): number {
  if (!Number.isFinite(value)) return 1
  const rounded = Math.round(value * 100) / 100
  return Math.max(SLIDESHOW_SPEED_MIN, Math.min(SLIDESHOW_SPEED_MAX, rounded))
}

export function evenDurationsMs(totalMs: number, count: number): number[] {
  if (count <= 0 || totalMs <= 0) return []
  const base = Math.floor(totalMs / count)
  const rem = totalMs % count
  return Array.from({ length: count }, (_, index) => Math.max(1, base + (index < rem ? 1 : 0)))
}

export function clampSlideshowFadeSec(holdSec: number[]): number {
  if (holdSec.length <= 1) return 0
  const minHold = Math.min(...holdSec)
  if (!Number.isFinite(minHold) || minHold <= 0) return 0.12
  return Math.min(SLIDESHOW_FADE_SEC, Math.max(0.12, minHold / 3))
}

/** Hold each still long enough that xfade overlap still yields `audioMs` of output. */
export function slideshowHoldDurationsMs(audioMs: number, count: number, fadeSec: number): number[] {
  if (count <= 1) return evenDurationsMs(audioMs, Math.max(1, count))
  const extra = Math.round(fadeSec * 1000) * (count - 1)
  return evenDurationsMs(audioMs + extra, count)
}

export function xfadeOffsetsSec(holdsMs: number[], fadeSec: number): number[] {
  const offsets: number[] = []
  let acc = 0
  for (let index = 0; index < holdsMs.length - 1; index += 1) {
    acc += (holdsMs[index] ?? 0) / 1000
    offsets.push(Math.max(0, acc - fadeSec * (index + 1)))
  }
  return offsets
}

export function buildXfadeFilterComplex(options: {
  count: number
  holdsMs: number[]
  fadeSec: number
  assFile?: string
  assFontsDir?: string
  speed: number
}): { filterComplex: string; videoMap: string; audioMap: string } {
  const count = Math.max(1, options.count)
  const prep = Array.from({ length: count }, (_, index) => {
    return `[${index}:v]fps=30,format=yuv420p,setsar=1,setpts=PTS-STARTPTS[v${index}]`
  }).join(';')
  const chunks = [prep]
  let video = 'v0'
  if (count > 1) {
    const offsets = xfadeOffsetsSec(options.holdsMs, options.fadeSec)
    const parts: string[] = []
    let last = 'v0'
    for (let index = 1; index < count; index += 1) {
      const out = index === count - 1 ? 'x' : `x${index}`
      const offset = (offsets[index - 1] ?? 0).toFixed(3)
      parts.push(
        `[${last}][v${index}]xfade=transition=fade:duration=${options.fadeSec.toFixed(3)}:offset=${offset}[${out}]`,
      )
      last = out
    }
    chunks.push(parts.join(';'))
    video = 'x'
  }
  if (options.assFile) {
    const fonts = options.assFontsDir
      ? `:fontsdir='${options.assFontsDir.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}'`
      : ''
    chunks.push(`[${video}]ass=${options.assFile}${fonts}[vs]`)
    video = 'vs'
  }
  const speed = Math.max(0.5, Math.min(2, options.speed))
  const audioIndex = count
  if (Math.abs(speed - 1) >= 0.001) {
    chunks.push(`[${video}]setpts=PTS/${speed}[v]`)
    chunks.push(`[${audioIndex}:a]${atempoFilter(speed)}[a]`)
    return { filterComplex: chunks.join(';'), videoMap: '[v]', audioMap: '[a]' }
  }
  return {
    filterComplex: chunks.join(';'),
    videoMap: `[${video}]`,
    audioMap: `${audioIndex}:a:0`,
  }
}

/** Landscape gets longer lines; portrait stays narrower so glyphs do not overflow. */
export function subtitleFontPx(fontSize: number, width: number, height: number): number {
  const scale = Math.min(width, height) / 1080
  return Math.max(36, Math.round(clampSlideshowFontSize(fontSize) * scale * 1.08))
}

/** How many characters fit on one centered line at this frame and font. */
export function subtitleWrapChars(width: number, height: number, fontSize = SLIDESHOW_FONT_DEFAULT): number {
  const px = subtitleFontPx(fontSize, width, height)
  const margin = Math.round(width * 0.08)
  const usable = Math.max(px * 6, width - margin * 2 - Math.round(px * 0.2))
  return Math.max(8, Math.min(16, Math.floor(usable / (px * 1.02))))
}

export function wrapSubtitleLines(text: string, maxChars = 22): string[] {
  const body = Array.from(normalizeJapaneseScriptChars(text))
  if (body.length === 0) return []
  if (body.length <= maxChars) return [body.join('')]
  const lines: string[] = []
  let rest = body
  while (rest.length > 0) {
    if (rest.length <= maxChars) {
      lines.push(rest.join(''))
      break
    }
    let breakAt = maxChars
    for (let index = maxChars - 1; index >= 8; index -= 1) {
      const char = rest[index]
      if (char === '、' || char === '，' || char === ',' || char === '。') {
        breakAt = index + 1
        break
      }
    }
    lines.push(rest.slice(0, breakAt).join(''))
    rest = rest.slice(breakAt)
  }
  return lines
}

export type KaraokeCue = {
  startMs: number
  endMs: number
  text: string
  charMs: number[]
}

const SUBTITLE_MIN_MS = 2200
const SUBTITLE_MS_PER_CHAR = 170
const SUBTITLE_FLOOR_MS = 1200

function groupWrappedLines(lines: string[]): string[] {
  const groups: string[] = []
  for (let index = 0; index < lines.length; index += 2) {
    groups.push([lines[index], lines[index + 1]].filter(Boolean).join('\n'))
  }
  return groups
}

function subtitleCharCount(text: string): number {
  return Math.max(1, Array.from(normalizeJapaneseScriptChars(text)).length)
}

export function subtitleReadingMs(text: string): number {
  return Math.max(SUBTITLE_MIN_MS, subtitleCharCount(text) * SUBTITLE_MS_PER_CHAR)
}

export function karaokeCoversScript(script: string, cues: KaraokeCue[]): boolean {
  return normalizeJapaneseScriptChars(cues.map((cue) => cue.text).join('')) === normalizeJapaneseScriptChars(script)
}

function allocateReadingDurations(cards: string[], wavMs: number): number[] {
  const mins = cards.map((card) => Math.min(subtitleReadingMs(card), wavMs))
  const minSum = mins.reduce((sum, value) => sum + value, 0)
  let durations: number[]
  if (minSum <= wavMs) {
    const extra = wavMs - minSum
    const weights = cards.map((card) => subtitleCharCount(card))
    const totalWeight = weights.reduce((sum, value) => sum + value, 0)
    durations = mins.map((min, index) => min + Math.round((extra * (weights[index] ?? 1)) / totalWeight))
  } else {
    const scale = wavMs / minSum
    durations = mins.map((min) => Math.max(SUBTITLE_FLOOR_MS, Math.round(min * scale)))
  }
  const sum = durations.reduce((total, value) => total + value, 0)
  if (sum > 0 && sum !== wavMs) {
    durations = durations.map((value) => Math.max(1, Math.round((value * wavMs) / sum)))
  }
  const drift = wavMs - durations.reduce((total, value) => total + value, 0)
  durations[durations.length - 1] = Math.max(1, (durations[durations.length - 1] ?? 0) + drift)
  return durations
}

/** Pack sentences into 2-line cards and hold each card long enough to read — no karaoke flash. */
export function karaokeCuesFromScript(script: string, durationMs: number, maxChars = 26): KaraokeCue[] {
  const wavMs = Math.max(1, Math.round(durationMs))
  const wrap = Math.max(10, Math.round(maxChars))
  const sentences = splitJapaneseSentences(script)
  const lines = sentences.flatMap((sentence) => wrapSubtitleLines(sentence, wrap))
  let groups = groupWrappedLines(lines)
  if (groups.length === 0 || !karaokeCoversScript(script, groups.map((text) => ({ startMs: 0, endMs: 0, text, charMs: [] })))) {
    groups = groupWrappedLines(wrapSubtitleLines(script, wrap))
  }
  if (groups.length === 0) return []
  const durations = allocateReadingDurations(groups, wavMs)
  let cursor = 0
  return groups.map((text, index) => {
    const startMs = cursor
    const endMs = index === groups.length - 1 ? wavMs : Math.min(wavMs, cursor + Math.max(1, durations[index] ?? 1))
    cursor = endMs
    const chars = Array.from(text.replaceAll('\n', ''))
    const charMs = evenDurationsMs(Math.max(40, endMs - startMs), Math.max(1, chars.length))
    return { startMs, endMs, text, charMs }
  })
}

/** First lines of the real script, held long enough to read inside a 10s preview. */
export function openingSubtitleCues(script: string, durationMs: number, maxChars = 16): KaraokeCue[] {
  const wavMs = Math.max(1000, Math.round(durationMs))
  const wrap = Math.max(8, Math.round(maxChars))
  const cards = subtitleCards(script, wrap)
  if (cards.length === 0) return []
  const selected: string[] = []
  let used = 0
  for (const card of cards) {
    const need = Math.min(wavMs, subtitleReadingMs(card))
    if (selected.length > 0 && used + need > wavMs + 400) break
    selected.push(card)
    used += need
    if (selected.length >= 8 || used >= wavMs) break
  }
  const durations = allocateReadingDurations(selected, wavMs)
  let cursor = 0
  return selected.map((text, index) => {
    const startMs = cursor
    const endMs = index === selected.length - 1 ? wavMs : Math.min(wavMs, cursor + Math.max(1, durations[index] ?? 1))
    cursor = endMs
    const chars = Array.from(text.replaceAll('\n', ''))
    return {
      startMs,
      endMs,
      text,
      charMs: evenDurationsMs(Math.max(40, endMs - startMs), Math.max(1, chars.length)),
    }
  })
}

/** Each script stays inside its own audio. Later files start after the previous durations. */
export function karaokeCuesFromAudioScripts(
  segments: Array<{ script: string; durationMs: number }>,
  maxChars = 26,
): KaraokeCue[] {
  const cues: KaraokeCue[] = []
  let offset = 0
  for (const segment of segments) {
    const duration = Math.max(0, Math.round(segment.durationMs))
    if (duration <= 0) continue
    const text = segment.script.trim()
    if (text) {
      for (const cue of karaokeCuesFromScript(text, duration, maxChars)) {
        cues.push({
          ...cue,
          startMs: cue.startMs + offset,
          endMs: cue.endMs + offset,
        })
      }
    }
    offset += duration
  }
  return cues
}

export type SpeechSpan = { startMs: number; endMs: number }

export function parseSilenceDetect(log: string, durationMs: number): Array<{ startMs: number; endMs: number }> {
  const pending: number[] = []
  const ranges: Array<{ startMs: number; endMs: number }> = []
  const duration = Math.max(0, Math.round(durationMs))
  for (const line of log.split(/\r?\n/)) {
    const start = /silence_start:\s*([0-9.]+)/.exec(line)
    if (start) {
      pending.push(Math.round(Number(start[1]) * 1000))
      continue
    }
    const end = /silence_end:\s*([0-9.]+)/.exec(line)
    if (!end || pending.length === 0) continue
    const startMs = pending.shift() ?? 0
    const endMs = Math.round(Number(end[1]) * 1000)
    if (endMs > startMs) ranges.push({ startMs, endMs })
  }
  for (const startMs of pending) {
    if (duration > startMs) ranges.push({ startMs, endMs: duration })
  }
  return ranges
}

/** Invert silence ranges into the stretches where the voice is actually present. */
export function speechSpansFromSilence(
  silences: Array<{ startMs: number; endMs: number }>,
  durationMs: number,
): SpeechSpan[] {
  const duration = Math.max(1, Math.round(durationMs))
  const cuts = silences
    .map((span) => ({
      startMs: Math.max(0, Math.min(duration, Math.round(span.startMs))),
      endMs: Math.max(0, Math.min(duration, Math.round(span.endMs))),
    }))
    .filter((span) => span.endMs - span.startMs >= 80)
    .sort((left, right) => left.startMs - right.startMs)
  const spans: SpeechSpan[] = []
  let cursor = 0
  for (const silence of cuts) {
    if (silence.startMs > cursor + 40) spans.push({ startMs: cursor, endMs: silence.startMs })
    cursor = Math.max(cursor, silence.endMs)
  }
  if (duration - cursor > 40) spans.push({ startMs: cursor, endMs: duration })
  return spans
}

export function scaleSpeechSpans(spans: SpeechSpan[], sourceMs: number, targetMs: number): SpeechSpan[] {
  const source = Math.max(1, Math.round(sourceMs))
  const target = Math.max(1, Math.round(targetMs))
  if (source === target) return spans
  const scale = target / source
  return spans
    .map((span) => ({
      startMs: Math.max(0, Math.min(target, Math.round(span.startMs * scale))),
      endMs: Math.max(0, Math.min(target, Math.round(span.endMs * scale))),
    }))
    .filter((span) => span.endMs > span.startMs)
}

function subtitleSentences(script: string): string[] {
  const lines = script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const sentences = lines.flatMap((line) => splitJapaneseSentences(line))
  return sentences.length > 0 ? sentences : splitJapaneseSentences(script)
}

function subtitleCards(script: string, wrap: number): string[] {
  const lines = subtitleSentences(script).flatMap((sentence) => wrapSubtitleLines(sentence, wrap))
  let cards = groupWrappedLines(lines)
  if (cards.length === 0 || !karaokeCoversScript(script, cards.map((text) => ({ startMs: 0, endMs: 0, text, charMs: [] })))) {
    cards = groupWrappedLines(wrapSubtitleLines(script, wrap))
  }
  return cards
}

/** Place each sentence on the spoken stretches and let long pauses stay empty. */
export function karaokeCuesAligned(
  script: string,
  durationMs: number,
  spans: SpeechSpan[],
  maxChars = 26,
): KaraokeCue[] {
  const wavMs = Math.max(1, Math.round(durationMs))
  const wrap = Math.max(10, Math.round(maxChars))
  const cards = subtitleCards(script, wrap)
  if (cards.length === 0) return []
  const speech = spans
    .map((span) => ({
      startMs: Math.max(0, Math.min(wavMs, Math.round(span.startMs))),
      endMs: Math.max(0, Math.min(wavMs, Math.round(span.endMs))),
    }))
    .filter((span) => span.endMs > span.startMs)
  const speechMs = speech.reduce((sum, span) => sum + (span.endMs - span.startMs), 0)
  if (speech.length === 0 || speechMs < Math.min(400, wavMs * 0.12)) {
    return karaokeCuesFromScript(script, wavMs, wrap)
  }
  const groups = fitSpeechGroups(bridgeSpeechSpans(speech, 420), cards.length)
  const weights = cards.map((card) => subtitleCharCount(card))
  let cardIndex = 0
  const placed: Array<{ text: string; startMs: number; endMs: number }> = []
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex]!
    const groupsLeft = groups.length - groupIndex
    const cardsLeft = cards.length - cardIndex
    if (cardsLeft <= 0) break
    const take = cardsForGroup(weights, cardIndex, groupsLeft, cardsLeft, groups, groupIndex)
    const slice = cards.slice(cardIndex, cardIndex + take)
    const sliceWeights = weights.slice(cardIndex, cardIndex + take)
    const duration = Math.max(1, group.endMs - group.startMs)
    const budgets = shareDuration(sliceWeights, duration)
    let cursor = group.startMs
    slice.forEach((text, index) => {
      const startMs = cursor
      const endMs = index === slice.length - 1 ? group.endMs : Math.min(group.endMs, cursor + (budgets[index] ?? 1))
      placed.push({ text, startMs, endMs: Math.max(startMs + 1, endMs) })
      cursor = endMs
    })
    cardIndex += take
  }
  return placed.map((cue, index) => {
    const nextStart = placed[index + 1]?.startMs ?? wavMs
    const endMs = Math.max(cue.startMs + 1, Math.min(wavMs, nextStart - (index === placed.length - 1 ? 0 : 80)))
    const chars = Array.from(cue.text.replaceAll('\n', ''))
    return {
      startMs: cue.startMs,
      endMs,
      text: cue.text,
      charMs: evenDurationsMs(Math.max(40, endMs - cue.startMs), Math.max(1, chars.length)),
    }
  })
}

function bridgeSpeechSpans(spans: SpeechSpan[], maxBridgeMs: number): SpeechSpan[] {
  const groups: SpeechSpan[] = []
  for (const span of spans) {
    const previous = groups[groups.length - 1]
    if (previous && span.startMs - previous.endMs <= maxBridgeMs) previous.endMs = span.endMs
    else groups.push({ ...span })
  }
  return groups
}

function fitSpeechGroups(groups: SpeechSpan[], cardCount: number): SpeechSpan[] {
  const fitted = groups.map((group) => ({ ...group }))
  while (fitted.length > Math.max(1, cardCount)) {
    let best = 0
    let bestGap = Number.POSITIVE_INFINITY
    for (let index = 0; index < fitted.length - 1; index += 1) {
      const gap = fitted[index + 1]!.startMs - fitted[index]!.endMs
      if (gap < bestGap) {
        bestGap = gap
        best = index
      }
    }
    fitted[best]!.endMs = fitted[best + 1]!.endMs
    fitted.splice(best + 1, 1)
  }
  return fitted
}

function cardsForGroup(
  weights: number[],
  cardIndex: number,
  groupsLeft: number,
  cardsLeft: number,
  groups: SpeechSpan[],
  groupIndex: number,
): number {
  if (cardsLeft <= groupsLeft) return 1
  const durationLeft = groups.slice(groupIndex).reduce((sum, group) => sum + Math.max(1, group.endMs - group.startMs), 0)
  const weightLeft = weights.slice(cardIndex).reduce((sum, weight) => sum + weight, 0)
  const target = ((groups[groupIndex]!.endMs - groups[groupIndex]!.startMs) / durationLeft) * weightLeft
  let taken = 0
  let accumulated = 0
  while (cardIndex + taken < weights.length - (groupsLeft - 1)) {
    const next = weights[cardIndex + taken] ?? 1
    if (taken > 0 && accumulated >= target) break
    accumulated += next
    taken += 1
  }
  return Math.max(1, taken)
}

function shareDuration(weights: number[], durationMs: number): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  const budgets = weights.map((weight) => Math.max(1, Math.round((durationMs * weight) / total)))
  const drift = durationMs - budgets.reduce((sum, value) => sum + value, 0)
  budgets[budgets.length - 1] = Math.max(1, (budgets[budgets.length - 1] ?? 1) + drift)
  return budgets
}

/** TTS chunk clocks: each spoken part keeps the text that was synthesized for it. */
export function karaokeCuesFromTimedParts(
  parts: Array<{ text: string; startMs: number; endMs: number }>,
  maxChars = 26,
): KaraokeCue[] {
  const cues: KaraokeCue[] = []
  for (const part of parts) {
    const start = Math.max(0, Math.round(part.startMs))
    const end = Math.max(start + 1, Math.round(part.endMs))
    const text = part.text.trim()
    if (!text) continue
    for (const cue of karaokeCuesAligned(text, end - start, [{ startMs: 0, endMs: end - start }], maxChars)) {
      cues.push({
        ...cue,
        startMs: cue.startMs + start,
        endMs: Math.min(end, cue.endMs + start),
      })
    }
  }
  return cues
}

function assTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms / 10))
  const hours = Math.floor(safe / 360000)
  const minutes = Math.floor(safe / 6000) % 60
  const seconds = Math.floor(safe / 100) % 60
  const centis = safe % 100
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`
}

function escapeAss(text: string): string {
  return text.replaceAll('\\', '').replaceAll('{', '｛').replaceAll('}', '｝')
}

function sanitizeAssText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s{0,3}#{1,6}\s+/, '').trim())
    .filter((line) => line.length > 0)
    .join('\n')
}

export function karaokeCuesToAss(
  cues: KaraokeCue[],
  options: { fontSize: number; width: number; height: number; fontName?: string; style?: SlideshowSubStyle },
): string {
  const style = parseSlideshowSubStyle(options.style)
  const fontSize = subtitleFontPx(options.fontSize, options.width, options.height)
  const marginV = Math.round(options.height * 0.08)
  const marginX = Math.round(options.width * 0.08)
  const fontName = options.fontName?.trim() || 'Yu Gothic'
  const scale = Math.min(options.width, options.height) / 1080
  const primary = hexToAssColor(style.textColor, 100)
  const outline = hexToAssColor(style.outlineColor, 100)
  const textOverride = hexToAssOverride(style.textColor)
  const outlineOverride = hexToAssOverride(style.outlineColor)
  const boxed = style.boxEnabled
  const textBord = Math.max(1, Math.round(style.outlineWidth * scale))
  const boxBord = Math.max(1, Math.round(style.boxPad * scale))
  const boxFill = hexToAssColor(style.boxColor, style.boxOpacity)
  const textStyle = [
    'Style: Default',
    fontName,
    String(fontSize),
    primary,
    primary,
    outline,
    '&H00000000',
    '-1',
    '0',
    '0',
    '0',
    '100',
    '100',
    '0',
    '0',
    '1',
    String(textBord),
    '0',
    '2',
    String(marginX),
    String(marginX),
    String(marginV),
    '1',
  ].join(',')
  const boxStyle = [
    'Style: Box',
    fontName,
    String(fontSize),
    boxFill,
    boxFill,
    boxFill,
    boxFill,
    '-1',
    '0',
    '0',
    '0',
    '100',
    '100',
    '0',
    '0',
    '3',
    String(boxBord),
    '0',
    '2',
    String(marginX),
    String(marginX),
    String(marginV),
    '1',
  ].join(',')
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${options.width}`,
    `PlayResY: ${options.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    boxed ? `${boxStyle}\n${textStyle}` : textStyle,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ]
  const stroke = `{\\b1\\bord${textBord}\\shad0\\3c${outlineOverride}\\1c${textOverride}}`
  const events = cues.flatMap((cue) => {
    const painted = sanitizeAssText(cue.text)
      .split('\n')
      .filter(Boolean)
      .map((line) => escapeAss(line))
      .join('\\N')
    const start = assTime(cue.startMs)
    const end = assTime(cue.endMs)
    const textLine = `Dialogue: 1,${start},${end},Default,,0,0,0,,${stroke}${painted}`
    if (!boxed) return [textLine]
    const boxLine = `Dialogue: 0,${start},${end},Box,,0,0,0,,{\\bord${boxBord}}${painted}`
    return [boxLine, textLine]
  })
  return `${header.join('\n')}\n${events.join('\n')}\n`
}

export function atempoFilter(speed: number): string {
  let remaining = clampSlideshowSpeed(speed)
  if (Math.abs(remaining - 1) < 0.001) return 'anull'
  const parts: string[] = []
  while (remaining > 2.001) {
    parts.push('atempo=2.00')
    remaining /= 2
  }
  while (remaining < 0.499) {
    parts.push('atempo=0.50')
    remaining /= 0.5
  }
  parts.push(`atempo=${remaining.toFixed(2)}`)
  return parts.join(',')
}

export function parseFfprobeDurationMs(jsonText: string): number | null {
  try {
    const parsed = JSON.parse(jsonText) as { format?: { duration?: unknown } }
    const seconds = Number(parsed.format?.duration)
    if (!Number.isFinite(seconds) || seconds <= 0) return null
    return Math.round(seconds * 1000)
  } catch {
    return null
  }
}

export function naturalFileSort(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' })
}
