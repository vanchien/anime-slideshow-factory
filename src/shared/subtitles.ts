import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const SUBTITLE_LINE_CHARS = 18

export type TimingSource = 'voicevox_query' | 'manual'

/** Strip markdown heading marks that should never appear burned into video. */
export function sanitizeSubtitleText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s{0,3}#{1,6}\s+/, '').trim())
    .filter((line) => line.length > 0)
    .join('\n')
}

/** Prefer installed CJK fonts so ASS is not tiny fallback. */
export function ffmpegFontsDirSuffix(): string {
  const dir = process.env.ASF_FONT_DIR?.trim()
  if (!dir || !existsSync(dir)) return ''
  const escaped = dir.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")
  return `:fontsdir='${escaped}'`
}

export function resolveJapaneseAssFont(
  fontsDir = join(process.env.WINDIR || 'C:\\Windows', 'Fonts'),
): string {
  const bundled = process.env.ASF_FONT_DIR?.trim()
  const dirs = bundled ? [bundled, fontsDir] : [fontsDir]
  const picks: Array<{ name: string; files: string[] }> = [
    {
      name: 'Noto Sans JP',
      files: ['NotoSansJP-Regular.otf', 'NotoSansJP-Bold.otf'],
    },
    {
      name: 'Noto Sans CJK JP',
      files: ['NotoSansCJKjp-Regular.otf', 'NotoSansCJKjp-Bold.otf', 'NotoSansCJKjp-Regular.ttf'],
    },
    { name: 'Yu Gothic', files: ['YuGothB.ttc', 'YuGothM.ttc', 'YuGothR.ttc'] },
    { name: 'Meiryo', files: ['meiryo.ttc', 'meiryob.ttc'] },
    { name: 'MS Gothic', files: ['msgothic.ttc'] },
  ]
  for (const dir of dirs) {
    for (const pick of picks) {
      if (pick.files.some((file) => existsSync(join(dir, file)))) return pick.name
    }
  }
  return 'Yu Gothic'
}

export interface PronunciationEntry {
  surface: string
  pronunciation: string
}

export interface SpokenMap {
  displayFrom: number
  displayTo: number
  spokenFrom: number
  spokenTo: number
}

export interface QueryPhrase {
  moraText: string
  lengthSec: number
}

export interface VoiceQuery {
  accent_phrases?: Array<{
    moras?: Array<{
      text?: string
      consonant_length?: number | null
      vowel_length?: number | null
    }>
    pause_mora?: { text?: string; vowel_length?: number | null } | null
  }>
  prePhonemeLength?: number
  postPhonemeLength?: number
  speedScale?: number
  pitchScale?: number
  intonationScale?: number
  volumeScale?: number
}

export interface SubtitleCue {
  startMs: number
  endMs: number
  text: string
  timingSource: TimingSource
}

export interface VoiceStyle {
  id: number
  name: string
}

export interface VoiceSpeaker {
  name: string
  styles: VoiceStyle[]
  speakerUuid?: string
}

interface CueRange {
  text: string
  from: number
  to: number
}

export function toKatakana(value: string): string {
  return Array.from(value).map(katakanaChar).join('')
}

export function applyPronunciation(
  text: string,
  entries: PronunciationEntry[],
): { spoken: string; map: SpokenMap[] } {
  const chars = Array.from(text)
  const sorted = entries
    .map((entry) => ({
      surface: Array.from(entry.surface.trim()),
      pronunciation: Array.from(toKatakana(entry.pronunciation.trim())),
    }))
    .filter((entry) => entry.surface.length > 0 && entry.pronunciation.length > 0)
    .sort((left, right) => right.surface.length - left.surface.length)
  const spoken: string[] = []
  const map: SpokenMap[] = []
  let index = 0
  while (index < chars.length) {
    const hit = sorted.find((entry) => sameAt(chars, index, entry.surface))
    const spokenFrom = spoken.length
    if (hit) {
      spoken.push(...hit.pronunciation)
      map.push({
        displayFrom: index,
        displayTo: index + hit.surface.length,
        spokenFrom,
        spokenTo: spoken.length,
      })
      index += hit.surface.length
      continue
    }
    spoken.push(katakanaChar(chars[index] ?? ''))
    map.push({
      displayFrom: index,
      displayTo: index + 1,
      spokenFrom,
      spokenTo: spoken.length,
    })
    index += 1
  }
  return { spoken: spoken.join(''), map }
}

export function missingSurfaces(text: string, surfaces: string[]): string[] {
  return surfaces.filter((surface) => surface.trim().length > 0 && !text.includes(surface.trim()))
}

export function wavDurationMs(bytes: Uint8Array): number | null {
  if (bytes.length < 44) return null
  if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') return null
  let offset = 12
  let byteRate = 0
  let dataSize = 0
  while (offset + 8 <= bytes.length) {
    const id = ascii(bytes, offset, 4)
    const size = readU32(bytes, offset + 4)
    const dataStart = offset + 8
    if (size < 0 || dataStart + size > bytes.length) return null
    if (id === 'fmt ' && size >= 16) {
      byteRate = readU32(bytes, dataStart + 8)
    }
    if (id === 'data') dataSize = size
    offset = dataStart + size + (size % 2)
  }
  if (byteRate <= 0 || dataSize <= 0) return null
  return Math.round((dataSize / byteRate) * 1000)
}

export function phrasesFromQuery(query: VoiceQuery): QueryPhrase[] {
  const speed = query.speedScale && query.speedScale > 0 ? query.speedScale : 1
  const phrases: QueryPhrase[] = []
  const pre = finite(query.prePhonemeLength) / speed
  if (pre > 0) phrases.push({ moraText: '', lengthSec: pre })
  for (const phrase of query.accent_phrases ?? []) {
    for (const mora of phrase.moras ?? []) {
      const length = (finite(mora.consonant_length) + finite(mora.vowel_length)) / speed
      phrases.push({ moraText: mora.text ?? '', lengthSec: length })
    }
    if (phrase.pause_mora) {
      phrases.push({
        moraText: phrase.pause_mora.text ?? '',
        lengthSec: finite(phrase.pause_mora.vowel_length) / speed,
      })
    }
  }
  const post = finite(query.postPhonemeLength) / speed
  if (post > 0) phrases.push({ moraText: '', lengthSec: post })
  return phrases
}

export function splitCueTexts(text: string): string[] {
  return cueRanges(text).map((cue) => cue.text)
}

export function buildSubtitles(input: {
  displayText: string
  spokenText: string
  map?: SpokenMap[]
  phrases: QueryPhrase[]
  wavDurationMs: number
}): SubtitleCue[] {
  const wavMs = Math.round(input.wavDurationMs)
  if (wavMs <= 0) return []
  const ranges = cueRanges(input.displayText)
  if (ranges.length === 0) return []
  const map = input.map ?? identityMap(input.displayText, input.spokenText)
  const aligned = map ? alignByMora(input.spokenText, input.phrases, ranges, map, wavMs) : null
  if (aligned) return clampCuesToWav(aligned, wavMs)
  const byPhrase = alignByPhrase(input.phrases, ranges, wavMs)
  if (byPhrase) return clampCuesToWav(byPhrase, wavMs)
  return clampCuesToWav(manualCues(ranges, wavMs), wavMs)
}

/** Keep every cue inside the WAV window so burned ASS never outruns/outlasts voice. */
export function clampCuesToWav(cues: SubtitleCue[], wavMs: number): SubtitleCue[] {
  if (wavMs <= 0 || cues.length === 0) return []
  return cues.map((cue, index) => {
    const startMs = Math.max(0, Math.min(cue.startMs, Math.max(0, wavMs - 1)))
    const rawEnd = index === cues.length - 1 ? wavMs : cue.endMs
    const endMs = Math.max(startMs + 40, Math.min(rawEnd, wavMs))
    return { ...cue, startMs, endMs }
  })
}

export function cuesToSrt(cues: SubtitleCue[]): string {
  return cues
    .map((cue, index) => {
      const text = sanitizeSubtitleText(cue.text)
      return `${index + 1}\r\n${srtTime(cue.startMs)} --> ${srtTime(cue.endMs)}\r\n${text}\r\n`
    })
    .join('\r\n')
}

export interface AssStyleOptions {
  fontName?: string
  fontSize?: number
  primaryColor?: string
  highlightColor?: string
  outlineColor?: string
  backColor?: string
  bold?: boolean
  outline?: number
  shadow?: number
  marginV?: number
  marginX?: number
  boxBackground?: boolean
}

/** Cinematic Bold: chữ trắng đậm, highlight vàng, viền đen dày, mép dưới an toàn. */
export const CINEMATIC_BOLD_ASS: Required<AssStyleOptions> = {
  fontName: 'Noto Sans JP',
  fontSize: 72,
  primaryColor: '&H00FFFFFF',
  highlightColor: '&H004AD5FF',
  outlineColor: '&H00000000',
  backColor: '&H80000000',
  bold: true,
  outline: 6,
  shadow: 3,
  marginV: 110,
  marginX: 80,
  boxBackground: false,
}

export function cuesToAss(cues: SubtitleCue[], style: AssStyleOptions = {}): string {
  const merged: Required<AssStyleOptions> = {
    ...CINEMATIC_BOLD_ASS,
    ...style,
    fontName: style.fontName ?? resolveJapaneseAssFont(),
  }
  const borderStyle = merged.boxBackground ? 3 : 1
  const bold = merged.bold ? -1 : 0
  const styleLine = [
    'Style: Default',
    merged.fontName,
    String(merged.fontSize),
    merged.primaryColor,
    merged.highlightColor,
    merged.outlineColor,
    merged.backColor,
    String(bold),
    '0',
    '0',
    '0',
    '100',
    '100',
    '0',
    '0',
    String(borderStyle),
    String(merged.outline),
    String(merged.shadow),
    '2',
    String(merged.marginX),
    String(merged.marginX),
    String(merged.marginV),
    '1',
  ].join(',')
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1920',
    'PlayResY: 1080',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    styleLine,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ]
  const events = cues.map((cue) => {
    const text = sanitizeSubtitleText(cue.text)
      .replaceAll('\n', '\\N')
      .replaceAll('{', '｛')
      .replaceAll('}', '｝')
    return `Dialogue: 0,${assTime(cue.startMs)},${assTime(cue.endMs)},Default,,0,0,0,,${text}`
  })
  return `${header.join('\n')}\n${events.join('\n')}\n`
}

function identityMap(display: string, spoken: string): SpokenMap[] | null {
  const left = Array.from(display)
  const right = Array.from(spoken)
  if (left.length !== right.length) return null
  return left.map((_, index) => ({
    displayFrom: index,
    displayTo: index + 1,
    spokenFrom: index,
    spokenTo: index + 1,
  }))
}

function alignByMora(
  spoken: string,
  phrases: QueryPhrase[],
  ranges: CueRange[],
  map: SpokenMap[],
  wavMs: number,
): SubtitleCue[] | null {
  const timed = spokenTimes(spoken, phrases)
  if (!timed) return null
  const querySec = timed.reduce((max, item) => Math.max(max, item.end), 0)
  if (querySec <= 0) return null
  const cues = ranges.map((range) => {
    const hits = map.filter((item) => item.displayTo > range.from && item.displayFrom < range.to)
    const spokenFrom = hits[0]?.spokenFrom ?? 0
    const spokenTo = hits[hits.length - 1]?.spokenTo ?? spokenFrom
    const slice = timed.filter((item) => item.index >= spokenFrom && item.index < spokenTo)
    const start = slice[0]?.start ?? 0
    const end = slice[slice.length - 1]?.end ?? start
    return { text: range.text, start, end }
  })
  if (cues.some((cue) => cue.end <= cue.start)) return null
  return scaleCues(cues, querySec, wavMs, 'voicevox_query')
}

function spokenTimes(
  spoken: string,
  phrases: QueryPhrase[],
): Array<{ index: number; start: number; end: number }> | null {
  const chars = Array.from(spoken)
  const slots: Array<{ text: string; start: number; end: number }> = []
  let clock = 0
  for (const phrase of phrases) {
    const text = Array.from(phrase.moraText)
    const length = Math.max(0, phrase.lengthSec)
    if (text.length === 0) {
      clock += length
      continue
    }
    const step = length / text.length
    for (let index = 0; index < text.length; index += 1) {
      slots.push({
        text: text[index] ?? '',
        start: clock + step * index,
        end: clock + step * (index + 1),
      })
    }
    clock += length
  }
  if (slots.length === 0) return null
  let slot = 0
  const timed: Array<{ index: number; start: number; end: number }> = []
  chars.forEach((char, index) => {
    const kana = katakanaChar(char)
    if (slot < slots.length && slots[slot]?.text === kana) {
      timed.push({ index, start: slots[slot].start, end: slots[slot].end })
      slot += 1
      return
    }
    const at = slot === 0 ? 0 : (slots[slot - 1]?.end ?? 0)
    timed.push({ index, start: at, end: at })
  })
  if (slot !== slots.length) return null
  return timed
}

function alignByPhrase(phrases: QueryPhrase[], ranges: CueRange[], wavMs: number): SubtitleCue[] | null {
  const timed: Array<{ start: number; end: number }> = []
  let clock = 0
  for (const phrase of phrases) {
    if (phrase.lengthSec <= 0) continue
    timed.push({ start: clock, end: clock + phrase.lengthSec })
    clock += phrase.lengthSec
  }
  if (timed.length < ranges.length || clock <= 0) return null
  const base = Math.floor(timed.length / ranges.length)
  const extra = timed.length % ranges.length
  let index = 0
  const cues = ranges.map((range, cueIndex) => {
    const count = base + (cueIndex >= ranges.length - extra ? 1 : 0)
    const group = timed.slice(index, index + count)
    index += count
    return {
      text: range.text,
      start: group[0]?.start ?? 0,
      end: group[group.length - 1]?.end ?? 0,
    }
  })
  return scaleCues(cues, clock, wavMs, 'voicevox_query')
}

function manualCues(ranges: CueRange[], wavMs: number): SubtitleCue[] {
  const slice = Math.floor(wavMs / ranges.length)
  if (slice < 1) {
    return [
      {
        startMs: 0,
        endMs: wavMs,
        text: ranges
          .slice(0, 2)
          .map((range) => range.text)
          .join('\n'),
        timingSource: 'manual',
      },
    ]
  }
  return ranges.map((range, index) => ({
    startMs: index * slice,
    endMs: index === ranges.length - 1 ? wavMs : (index + 1) * slice,
    text: range.text,
    timingSource: 'manual' as const,
  }))
}

function scaleCues(
  cues: Array<{ text: string; start: number; end: number }>,
  querySec: number,
  wavMs: number,
  timingSource: TimingSource,
): SubtitleCue[] {
  const scaled = cues.map((cue) => ({
    text: cue.text,
    startMs: Math.round((cue.start / querySec) * wavMs),
    endMs: Math.round((cue.end / querySec) * wavMs),
    timingSource,
  }))
  if (scaled.length === 0) return []
  scaled[0].startMs = 0
  for (let index = 0; index < scaled.length; index += 1) {
    const cue = scaled[index]
    if (index > 0 && cue.startMs < scaled[index - 1].endMs) cue.startMs = scaled[index - 1].endMs
    if (cue.endMs <= cue.startMs) cue.endMs = Math.min(wavMs, cue.startMs + 1)
  }
  scaled[scaled.length - 1].endMs = wavMs
  return scaled
}

function cueRanges(text: string): CueRange[] {
  const chars = Array.from(text.replaceAll('\r\n', '\n'))
  const sentences: CueRange[] = []
  let start = 0
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]
    if (char !== '\n' && char !== '。' && char !== '！' && char !== '？' && char !== '!' && char !== '?') continue
    pushSentence(sentences, chars, start, index + 1)
    start = index + 1
  }
  pushSentence(sentences, chars, start, chars.length)
  const cues: CueRange[] = []
  for (const sentence of sentences) {
    const lines = wrapRange(Array.from(sentence.text), sentence.from)
    let group: CueRange[] = []
    const flush = () => {
      if (group.length === 0) return
      cues.push({
        text: group.map((line) => line.text).join('\n'),
        from: group[0].from,
        to: group[group.length - 1].to,
      })
      group = []
    }
    for (const line of lines) {
      if (group.length === 2) flush()
      group.push(line)
    }
    flush()
  }
  return cues
}

function pushSentence(target: CueRange[], chars: string[], from: number, to: number) {
  let start = from
  let end = to
  while (start < end && isGap(chars[start])) start += 1
  while (end > start && isGap(chars[end - 1])) end -= 1
  if (start >= end) return
  target.push({ text: chars.slice(start, end).join(''), from: start, to: end })
}

function isGap(char: string | undefined): boolean {
  return char === ' ' || char === '\n' || char === '\t' || char === '　'
}

function wrapRange(chars: string[], offset: number): CueRange[] {
  const cleaned = chars.join('').trim()
  if (!cleaned) return []
  const body = Array.from(cleaned)
  const pad = chars.join('').indexOf(cleaned)
  const origin = offset + Math.max(0, pad)
  if (body.length <= SUBTITLE_LINE_CHARS) {
    return [{ text: cleaned, from: origin, to: origin + body.length }]
  }
  let breakAt = -1
  for (let index = SUBTITLE_LINE_CHARS - 1; index >= 8; index -= 1) {
    const char = body[index]
    if (char === '、' || char === '，' || char === ',' || char === ' ') {
      breakAt = index + 1
      break
    }
  }
  if (breakAt < 0) breakAt = SUBTITLE_LINE_CHARS
  const head = body.slice(0, breakAt)
  const tail = body.slice(breakAt)
  return [
    { text: head.join(''), from: origin, to: origin + head.length },
    ...wrapRange(tail, origin + head.length),
  ]
}

function srtTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms))
  const hours = Math.floor(safe / 3600000)
  const minutes = Math.floor(safe / 60000) % 60
  const seconds = Math.floor(safe / 1000) % 60
  const millis = safe % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`
}

function assTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms / 10))
  const hours = Math.floor(safe / 360000)
  const minutes = Math.floor(safe / 6000) % 60
  const seconds = Math.floor(safe / 100) % 60
  const centis = safe % 100
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centis).padStart(2, '0')}`
}

function katakanaChar(char: string): string {
  const code = char.codePointAt(0) ?? 0
  if (code >= 0x3041 && code <= 0x3096) return String.fromCodePoint(code + 0x60)
  return char
}

function sameAt(chars: string[], index: number, surface: string[]): boolean {
  if (index + surface.length > chars.length) return false
  return surface.every((char, offset) => chars[index + offset] === char)
}

function finite(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let text = ''
  for (let index = 0; index < length; index += 1) text += String.fromCharCode(bytes[offset + index] ?? 0)
  return text
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24)
  )
}

export interface VoiceCast {
  styleId: number
  speakerName: string
  styleName: string
}

export interface PronunciationRecord {
  id: string
  projectId: string
  surface: string
  pronunciation: string
  updatedAt: string
}

export interface VoiceScene {
  sceneId: string
  number: number
  title: string
  sourceNarration: string
  japanese: string
  missingTerms: string[]
  take: {
    status: string
    durationMs: number
    errorMessage: string | null
    timingSource: TimingSource
    wavReady: boolean
    speakerName: string
    styleName: string
  } | null
  cues: SubtitleCue[]
}

export interface VoiceDesk {
  cast: VoiceCast | null
  dictionary: PronunciationRecord[]
  scenes: VoiceScene[]
  fontInstalled: boolean
}
