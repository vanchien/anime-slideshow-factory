import type { VoiceFinetune } from './voice-train'

export type JapaneseVoiceMode = 'original' | 'anime'

/**
 * Base model used for zero-shot cloning. v4 follows the reference's pitch movement more closely;
 * v2ProPlus is the proven default and stays available.
 */
export type JapaneseVoiceModel = 'v2proplus' | 'v4'

export const VOICE_MODELS: Array<{ id: JapaneseVoiceModel; label: string; gpt: string; sovits: string }> = [
  {
    id: 'v2proplus',
    label: 'v2ProPlus — ổn định',
    gpt: 'GPT_SoVITS/pretrained_models/s1v3.ckpt',
    sovits: 'GPT_SoVITS/pretrained_models/v2Pro/s2Gv2ProPlus.pth',
  },
  {
    id: 'v4',
    label: 'v4 — bám ngữ điệu gốc hơn',
    gpt: 'GPT_SoVITS/pretrained_models/s1v3.ckpt',
    sovits: 'GPT_SoVITS/pretrained_models/gsv-v4-pretrained/s2Gv4.pth',
  },
]

export function voiceModelById(id: string | undefined) {
  return VOICE_MODELS.find((model) => model.id === id) ?? VOICE_MODELS[0]!
}

/**
 * Text-to-Speech settings for a cloned voice.
 * stability: 0 = creative (varied phrasing, more emotion) … 1 = robust (steady, predictable).
 * similarity: how much of the voice's recordings the engine leans on (main clip only → all clips).
 */
export interface TtsVoiceSettings {
  model: JapaneseVoiceModel
  /** Use the voice's own fine-tuned model (v2ProPlus only) when it has one. */
  useTrained: boolean
  stability: number
  similarity: number
  voiceColor: 'natural' | 'deep' | 'warm' | 'light' | 'soft'
  effects: { filter: 'none' | 'phone' | 'radio' | 'muffled'; noise: number; space: number; distance: number }
}

export const DEFAULT_TTS_SETTINGS: TtsVoiceSettings = {
  model: 'v2proplus',
  useTrained: true,
  stability: 0.5,
  similarity: 0.75,
  voiceColor: 'natural',
  effects: { filter: 'none', noise: 0, space: 0, distance: 0 },
}

const unit = (value: unknown, fallback: number) => {
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback
}

export function normalizeTtsSettings(raw: unknown): TtsVoiceSettings {
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const effects = body.effects && typeof body.effects === 'object' ? (body.effects as Record<string, unknown>) : {}
  const colors = ['natural', 'deep', 'warm', 'light', 'soft'] as const
  const filters = ['none', 'phone', 'radio', 'muffled'] as const
  return {
    model: body.model === 'v4' ? 'v4' : 'v2proplus',
    useTrained: body.useTrained !== false,
    stability: unit(body.stability, DEFAULT_TTS_SETTINGS.stability),
    similarity: unit(body.similarity, DEFAULT_TTS_SETTINGS.similarity),
    voiceColor: colors.includes(body.voiceColor as (typeof colors)[number])
      ? (body.voiceColor as TtsVoiceSettings['voiceColor'])
      : 'natural',
    effects: {
      filter: filters.includes(effects.filter as (typeof filters)[number])
        ? (effects.filter as TtsVoiceSettings['effects']['filter'])
        : 'none',
      noise: unit(effects.noise, 0),
      space: unit(effects.space, 0),
      distance: unit(effects.distance, 0),
    },
  }
}

/**
 * Stability → sampling. 0.5 keeps the mode's tuned values exactly; lower opens sampling up
 * (more varied intonation), higher narrows it (steadier, closer to the reference's delivery).
 */
export function samplingForStability(
  base: { temperature: number; top_k: number; top_p: number },
  stability: number,
): { temperature: number; top_k: number; top_p: number } {
  const s = unit(stability, 0.5)
  const creative = { temperature: Math.max(base.temperature, 0.95), top_k: Math.max(base.top_k, 20), top_p: 1 }
  const robust = { temperature: 0.3, top_k: 4, top_p: 0.65 }
  const [from, to, t] = s <= 0.5 ? [creative, base, s / 0.5] : [base, robust, (s - 0.5) / 0.5]
  const lerp = (a: number, b: number) => a + (b - a) * t
  return {
    temperature: Math.round(lerp(from.temperature, to.temperature) * 100) / 100,
    top_k: Math.max(1, Math.round(lerp(from.top_k, to.top_k))),
    top_p: Math.round(lerp(from.top_p, to.top_p) * 100) / 100,
  }
}

/** Similarity → how many of the voice's supporting clips go to the engine with the main clip. */
export function auxForSimilarity<T>(aux: T[], similarity: number): T[] {
  const s = unit(similarity, DEFAULT_TTS_SETTINGS.similarity)
  if (s < 1 / 3) return []
  if (s < 2 / 3) return aux.slice(0, 1)
  return aux
}
export type JapaneseVoiceCloneStatus = 'not_cloned' | 'ready'
export type JapanesePromptLang = 'ja' | 'en' | 'zh' | 'yue' | 'ko'

/** Languages GPT-SoVITS v2ProPlus can clone + speak. (Vietnamese is NOT supported by the engine.) */
export interface VoiceLanguageInfo {
  id: JapanesePromptLang
  /** Label shown in the UI. */
  label: string
  shortLabel: string
  /** Whisper language code for the AI Agent ASR. */
  whisperCode: string
  /** Upper bound of characters per second used to size the reference prompt. */
  promptCharsPerSec: number
  /** Average narration speed in characters/second (drives loop-guard duration limits). */
  speechCharsPerSec: number
  /** Words are separated by spaces (en/ko) – sentences are joined with a space. */
  spaced: boolean
  /** Prefix of generated audio file names. */
  filePrefix: string
  sampleText: string
  placeholder: string
}

export const VOICE_LANGUAGES: readonly VoiceLanguageInfo[] = [
  {
    id: 'ja',
    label: 'Tiếng Nhật · 日本語',
    shortLabel: 'JA',
    whisperCode: 'ja',
    promptCharsPerSec: 8,
    speechCharsPerSec: 6.4,
    spaced: false,
    filePrefix: 'Japanese',
    sampleText: 'こんにちは。今日はいい天気ですね。',
    placeholder: 'Dán kịch bản tiếng Nhật…',
  },
  {
    id: 'en',
    label: 'Tiếng Anh · English',
    shortLabel: 'EN',
    whisperCode: 'en',
    promptCharsPerSec: 16,
    speechCharsPerSec: 12,
    spaced: true,
    filePrefix: 'English',
    sampleText: "Hello. The weather is lovely today, isn't it?",
    placeholder: 'Paste your English script…',
  },
  {
    id: 'zh',
    label: 'Tiếng Trung · 中文',
    shortLabel: 'ZH',
    whisperCode: 'zh',
    promptCharsPerSec: 7,
    speechCharsPerSec: 3.8,
    spaced: false,
    filePrefix: 'Chinese',
    sampleText: '你好。今天天气真不错，对吧？',
    placeholder: 'Dán kịch bản tiếng Trung…',
  },
  {
    id: 'ko',
    label: 'Tiếng Hàn · 한국어',
    shortLabel: 'KO',
    whisperCode: 'ko',
    promptCharsPerSec: 10,
    speechCharsPerSec: 6,
    spaced: true,
    filePrefix: 'Korean',
    sampleText: '안녕하세요. 오늘 날씨가 정말 좋네요.',
    placeholder: 'Dán kịch bản tiếng Hàn…',
  },
  {
    id: 'yue',
    label: 'Tiếng Quảng · 粵語',
    shortLabel: 'YUE',
    whisperCode: 'yue',
    promptCharsPerSec: 7,
    speechCharsPerSec: 3.8,
    spaced: false,
    filePrefix: 'Cantonese',
    sampleText: '你好。今日天氣好好呀。',
    placeholder: 'Dán kịch bản tiếng Quảng Đông…',
  },
]

export function voiceLanguageInfo(lang: JapanesePromptLang | string | null | undefined): VoiceLanguageInfo {
  return VOICE_LANGUAGES.find((item) => item.id === lang) ?? VOICE_LANGUAGES[0]!
}

/** Does the text contain characters of this language (guards «English voice + Japanese script»)? */
export function scriptHasLanguage(text: string, lang: JapanesePromptLang): boolean {
  if (lang === 'ja') return /[\u3040-\u30ff\u4e00-\u9fff]/u.test(text)
  if (lang === 'zh' || lang === 'yue') return /[\u4e00-\u9fff]/u.test(text)
  if (lang === 'ko') return /[\uac00-\ud7af]/u.test(text)
  return /[A-Za-z]/.test(text)
}

/** Chunk size (chars) giving the same speech length (~28 s) in every language. */
export function chunkCharBudget(lang: JapanesePromptLang, baseJapaneseChars: number): number {
  return Math.max(24, Math.round((baseJapaneseChars * voiceLanguageInfo(lang).speechCharsPerSec) / 6.4))
}

export interface JapaneseMasterVoice {
  id: 'master'
  status: JapaneseVoiceCloneStatus
  refAudioPath: string | null
  /** Prompt text sent to GPT-SoVITS — must match the locked ref.wav segment. */
  refText: string
  /** Full transcript the user pasted (may be longer than refText). */
  sourceTranscript: string
  /** Language of the reference audio transcript. */
  promptLang: JapanesePromptLang
  /** Language the user chose for this voice — narration is generated in it. */
  language: JapanesePromptLang
  sourceFileName: string | null
  refDurationSec: number | null
  previewPath: string | null
  createdAt: string | null
  updatedAt: string | null
  /** Active library slot mirrored into master/, e.g. voice_001. */
  selectedVoiceId: string | null
}

/** How a saved voice should be driven so it speaks like the reference (found by the AI Agent). */
export interface VoiceTuning {
  /** Match-metric version the score was measured with. */
  metric: number
  /** Sampling seed whose intonation matched the reference best. */
  seed: number
  /** Multiplies the user's speed so tempo equals the speaker's real tempo. */
  speedFactor: number
  /** Silence between sentences when chunks are joined (ms) — the speaker's typical pause. */
  sentencePauseMs: number
  f0MedianHz: number | null
  pitchRangeSt: number | null
  auxKept: number
  auxDropped: number
}

/** One numbered clone saved for reuse across sessions. */
export interface JapaneseSavedVoice {
  id: string
  number: number
  name: string
  sourceFileName: string | null
  /** Absolute path of the narration sample used to learn/clone (for «Học tiếp»). */
  sourceFilePath?: string | null
  /** Last learn match score 0–1 when learned by AI Agent. */
  learnMatchScore?: number | null
  learnVerified?: boolean | null
  refDurationSec: number | null
  refText: string
  sourceTranscript: string
  promptLang: JapanesePromptLang
  /** Language chosen before learning; fixed for the lifetime of the voice. */
  language: JapanesePromptLang
  /** Seed / tempo / pause tuning from the AI Agent (absent on voices learned before this feature). */
  tuning?: VoiceTuning | null
  /** Model fine-tuned on this speaker («Huấn luyện sâu»); absent until trained. */
  finetune?: VoiceFinetune | null
  createdAt: string
  updatedAt: string
  hasPreview: boolean
}

export interface JapaneseVoiceEngineStatus {
  engine: 'gpt-sovits'
  running: boolean
  starting: boolean
  url: string
  detail: string
  cuda: boolean | null
  repoReady: boolean
  model: string
  master: JapaneseMasterVoice
  voices: JapaneseSavedVoice[]
  selectedVoiceId: string | null
}

/** Clone always locks Master Voice; preview may still fail (engine / model cache). */
export interface JapaneseVoiceCloneResult extends JapaneseVoiceEngineStatus {
  cloneMeta: {
    voiceId: string
    voiceNumber: number
    durationSec: number
    promptAligned: boolean
    previewOk: boolean
    previewError: string | null
    previewBase64: string | null
    /** Present when clone came from the long-audio learn agent. */
    learned?: boolean
    auxClips?: number
    learnOverall?: number
    /** «Học tiếp»: false when the new attempt did not beat the saved voice (saved voice kept). */
    learnImproved?: boolean
    learnPreviousScore?: number | null
    learnAttemptScore?: number
  }
}

export type {
  VoiceLearnProgress,
  VoiceLearnReport,
  VoiceLearnPrinciple,
  VoiceLearnPrincipleId,
  VoiceLearnScores,
  VoiceLearnVerifyCheck,
} from './voice-learn-agent'

export {
  VOICE_LEARN_PRINCIPLES,
  VOICE_LEARN_MATCH_TARGET,
  VOICE_LEARN_MATCH_WARN,
  formatVoiceLearnScore,
  formatLearnEta,
} from './voice-learn-agent'

export interface JapaneseVoiceJob {
  id: string
  mode: JapaneseVoiceMode
  speed: number
  language?: JapanesePromptLang
  format: 'wav' | 'mp3'
  filePath: string
  fileName: string
  durationMs: number
  chunkCount: number
  createdAt: string
  voiceId: string | null
  voiceNumber: number | null
  scriptChars?: number
  expectedDurationMs?: number
  coverageOk?: boolean
  overlapOk?: boolean
  partsSaved?: number
}

export type JapaneseTtsPurpose = 'preview' | 'generate'

/** Preview keeps some expressiveness; generate stays short/stable so T2S does not loop. */
export function modeInferenceParams(
  mode: JapaneseVoiceMode,
  speed: number,
  purpose: JapaneseTtsPurpose = 'preview',
): {
  temperature: number
  top_k: number
  top_p: number
  speed_factor: number
  fragment_interval: number
  repetition_penalty: number
} {
  const clamped = Math.max(0.5, Math.min(2, speed))
  if (purpose === 'generate') {
    if (mode === 'anime') {
      return {
        temperature: 0.7,
        top_k: 10,
        top_p: 0.88,
        speed_factor: clamped,
        fragment_interval: 0.06,
        repetition_penalty: 1.2,
      }
    }
    return {
      temperature: 0.55,
      top_k: 8,
      top_p: 0.82,
      speed_factor: clamped,
      fragment_interval: 0.06,
      // 1.65 flattened the pitch contour (measured: 5 sentences crushed into the 8s reference
      // length, monotone). 1.2 lets the reference's rises, falls and phrase pauses come through.
      repetition_penalty: 1.2,
    }
  }
  if (mode === 'anime') {
    return {
      temperature: 1,
      top_k: 20,
      top_p: 1,
      speed_factor: clamped,
      fragment_interval: 0.1,
      repetition_penalty: 1.3,
    }
  }
  return {
    temperature: 0.85,
    top_k: 15,
    top_p: 1,
    speed_factor: clamped,
    fragment_interval: 0.12,
    repetition_penalty: 1.35,
  }
}

export type JapaneseGenerateProgress = {
  stage: 'normalize' | 'split' | 'queue' | 'gpu' | 'merge' | 'done'
  current: number
  total: number
  detail: string
}

/** Unify Kanji/Hiragana/Katakana/punctuation without dropping letters. */
export function normalizeJapaneseScript(text: string, lang: JapanesePromptLang = 'ja'): string {
  const spaced = voiceLanguageInfo(lang).spaced
  let value = text.replace(/^\uFEFF/, '')
  value = value.replaceAll('．', spaced ? '.' : '。').replaceAll('｡', spaced ? '.' : '。')
  value = value.normalize('NFKC')
  value = value.replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  if (spaced) {
    value = value.replaceAll('。', '.')
    value = value.replace(/[!！]{1,}/g, '!')
    value = value.replace(/[?？]{1,}/g, '?')
  } else {
    value = value.replace(/[!！]{1,}/g, '！')
    value = value.replace(/[?？]{1,}/g, '？')
    value = value.replaceAll('。。', '。')
    value = value.replaceAll('、、', '、')
  }
  const endPattern = spaced ? /[.!?]+["'”’」』)）]*$/ : /[。！？!?]+[」』)）]*$/
  value = value.replace(/[ \t]+\n/g, '\n')
  value = value.replace(/[ \t]{2,}/g, ' ')
  value = value.replace(/\n{3,}/g, '\n\n')
  const lines = value.split('\n')
  const joined: string[] = []
  let buffer = ''
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      if (buffer) {
        joined.push(buffer)
        buffer = ''
      }
      continue
    }
    buffer = buffer ? `${buffer}${spaced ? ' ' : ''}${trimmed}` : trimmed
    if (endPattern.test(buffer)) {
      joined.push(buffer)
      buffer = ''
    }
  }
  if (buffer) joined.push(buffer)
  return joined.join('\n').trim()
}

const SENTENCE_END = new Set(['。', '！', '？', '!', '?'])
const QUOTE_OPEN = new Set(['「', '『'])
const QUOTE_CLOSE = new Set(['」', '』', ')', '）'])

/** Split only on real sentence ends. Dialogue inside 「…」 stays one sentence. Never drop characters. */
export function splitJapaneseSentences(text: string, lang: JapanesePromptLang = 'ja'): string[] {
  const chars = Array.from(text.replaceAll('\r\n', '\n').trim())
  if (chars.length === 0) return []
  const spaced = voiceLanguageInfo(lang).spaced
  const sentences: string[] = []
  let buffer = ''
  let quotes = 0
  const flush = () => {
    const trimmed = buffer.replace(/[ \t]+/g, ' ').trim()
    if (trimmed) sentences.push(trimmed)
    buffer = ''
  }
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index] ?? ''
    if (char === '\n' || char === '\r') {
      if (spaced && buffer && !buffer.endsWith(' ')) buffer += ' '
      continue
    }
    if (!spaced && QUOTE_OPEN.has(char)) quotes += 1
    buffer += char
    if (!spaced && QUOTE_CLOSE.has(char) && quotes > 0) quotes -= 1
    const longQuote = quotes > 0 && Array.from(buffer).length >= 240
    const isEnd = spaced ? isSpacedSentenceEnd(chars, index, buffer) : SENTENCE_END.has(char)
    if (isEnd && (quotes === 0 || longQuote)) {
      while (index + 1 < chars.length && SENTENCE_END.has(chars[index + 1] ?? '')) {
        index += 1
        buffer += chars[index] ?? ''
      }
      const closers = spaced ? SPACED_CLOSERS : QUOTE_CLOSE
      while (index + 1 < chars.length && closers.has(chars[index + 1] ?? '')) {
        index += 1
        buffer += chars[index] ?? ''
        if (quotes > 0) quotes -= 1
      }
      flush()
      if (longQuote) quotes = 0
    }
  }
  flush()
  return sentences
}

const SPACED_CLOSERS = new Set(['"', "'", '”', '’', '」', '』', ')', '）'])
const NON_TERMINAL_WORDS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'vs', 'sr', 'jr', 'e.g', 'i.e'])

/** `"Really?" she asked.` — a closing quote followed by a lowercase word continues the sentence. */
function isDialogueTag(chars: string[], index: number): boolean {
  let cursor = index + 1
  while (chars[cursor] === '!' || chars[cursor] === '?') cursor += 1
  let quoted = false
  while (SPACED_CLOSERS.has(chars[cursor] ?? '')) {
    quoted = true
    cursor += 1
  }
  if (!quoted) return false
  while (/[ \t\n]/.test(chars[cursor] ?? '')) cursor += 1
  return /\p{Ll}/u.test(chars[cursor] ?? '')
}

/** English/Korean sentence end: . ! ? followed by space/end/closing quote; skips «Mr.», «J. K.» and decimals. */
function isSpacedSentenceEnd(chars: string[], index: number, buffer: string): boolean {
  const char = chars[index] ?? ''
  if (char === '!' || char === '?') return !isDialogueTag(chars, index)
  if (char !== '.') return false
  const next = chars[index + 1]
  if (next !== undefined && !/\s/u.test(next) && !SPACED_CLOSERS.has(next) && next !== '.') return false
  if (next === '.') return false
  const word = /([A-Za-z.]+)\.$/.exec(buffer)?.[1] ?? ''
  if (word && NON_TERMINAL_WORDS.has(word.toLowerCase())) return false
  if (word.length === 1 && /[A-Z]/.test(word) && word !== 'I') return false
  return true
}

export function adjacentChunkOverlap(left: string, right: string): number {
  const a = normalizeJapaneseScriptChars(left)
  const b = normalizeJapaneseScriptChars(right)
  const max = Math.min(40, Math.floor(a.length / 2), b.length)
  for (let size = max; size >= 8; size -= 1) {
    if (a.slice(-size) === b.slice(0, size)) return size
  }
  return 0
}

/**
 * Pack whole sentences up to maxChars / maxSentences.
 * Never cut inside a sentence; never start a chunk with the tail of the previous one.
 */
/**
 * Narration is synthesized one sentence per engine call, so every sentence gets its own melody and the
 * speaker's pause after it. A very short sentence ("はい。", "Yes.") rides with the next one: alone it
 * gives the engine too little text and the take often comes out garbled.
 */
export function mergeShortSentenceChunks(chunks: string[], lang: JapanesePromptLang = 'ja'): string[] {
  const spaced = voiceLanguageInfo(lang).spaced
  const tooShort = (text: string) =>
    spaced ? text.trim().split(/\s+/).filter(Boolean).length < 3 : Array.from(text.replace(/\s/g, '')).length < 7
  const out: string[] = []
  let carry = ''
  for (const chunk of chunks) {
    const text = carry ? `${carry}${spaced ? ' ' : ''}${chunk}` : chunk
    if (tooShort(chunk) && !carry) {
      carry = chunk
      continue
    }
    carry = ''
    out.push(text)
  }
  if (carry) {
    if (out.length > 0) out[out.length - 1] = `${out[out.length - 1]}${spaced ? ' ' : ''}${carry}`
    else out.push(carry)
  }
  return out
}

export function packJapaneseSentences(
  sentences: string[],
  maxChars = 48,
  maxSentences = 8,
  lang: JapanesePromptLang = 'ja',
): string[] {
  const spaced = voiceLanguageInfo(lang).spaced
  const joiner = spaced ? ' ' : ''
  const endPattern = spaced ? /[.!?]+["'”’」』)）]*$/ : /[。！？!?][」』)）]*$/
  const chunks: string[] = []
  let buffer = ''
  let count = 0
  const flush = () => {
    if (buffer) {
      chunks.push(buffer)
      buffer = ''
      count = 0
    }
  }
  for (const raw of sentences) {
    const piece = raw.trim()
    if (!piece) continue
    const incomplete = Boolean(buffer) && !endPattern.test(buffer)
    if (incomplete) {
      buffer += joiner + piece
      continue
    }
    if (!buffer) {
      buffer = piece
      count = 1
      continue
    }
    const overChars = Array.from(buffer + joiner + piece).length > maxChars
    const overSentences = count >= maxSentences
    if (overChars || overSentences) {
      flush()
      buffer = piece
      count = 1
      continue
    }
    buffer += joiner + piece
    count += 1
  }
  flush()
  return chunks
}

/**
 * Pack whole sentences up to maxChars. Never cut inside a sentence.
 * A sentence longer than maxChars stays one GPU job.
 */
export function splitJapaneseTtsChunks(text: string, maxChars = 48, lang: JapanesePromptLang = 'ja'): string[] {
  return packJapaneseSentences(splitJapaneseSentences(text, lang), maxChars, 8, lang)
}

export function narrationPlanIssue(normalized: string, chunks: string[]): string | null {
  if (chunks.length === 0) return 'empty'
  if (!chunksMatchScript(normalized, chunks)) return 'coverage'
  return null
}

export function prepareJapaneseNarration(
  text: string,
  maxChars = 180,
  maxSentences = 4,
  lang: JapanesePromptLang = 'ja',
): { normalized: string; chunks: string[]; sentenceCount: number; ok: boolean; reason: string | null } {
  const normalized = normalizeJapaneseScript(text, lang)
  const sentences = splitJapaneseSentences(normalized, lang)
  let chunks = packJapaneseSentences(sentences, maxChars, maxSentences, lang)
  if (chunks.length === 0 && normalized) {
    chunks = [normalized.replace(/\s+/g, voiceLanguageInfo(lang).spaced ? ' ' : '')]
  }
  const reason = narrationPlanIssue(normalized, chunks)
  if (reason === 'coverage' && chunks.length > 0) {
    // Whitespace-only drift must not block generate — keep packed sentences.
    return { normalized, chunks, sentenceCount: sentences.length, ok: true, reason: null }
  }
  return { normalized, chunks, sentenceCount: sentences.length, ok: !reason, reason }
}

const JP_CHAR = /[\u3040-\u30ff\u31f0-\u31ff\u4e00-\u9fff]/u

function scoreJapaneseText(text: string): number {
  let score = 0
  for (const char of text) {
    if (char === '\uFFFD') score -= 12
    else if (JP_CHAR.test(char)) score += 2
    else if (char.charCodeAt(0) < 32 && char !== '\n' && char !== '\r' && char !== '\t') score -= 4
  }
  return score
}

/** UTF-8 / UTF-16 / Shift-JIS Japanese TXT (novels often saved as Shift-JIS). */
export function decodeJapaneseTxt(bytes: Uint8Array): { text: string; encoding: string } {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' }
  }
  const utf8 = new TextDecoder('utf-8').decode(bytes)
  const utf8Score = scoreJapaneseText(utf8)
  let sjis = ''
  let sjisScore = Number.NEGATIVE_INFINITY
  try {
    sjis = new TextDecoder('shift_jis').decode(bytes)
    sjisScore = scoreJapaneseText(sjis)
  } catch {
    // Node without ICU shift_jis support
  }
  if (sjisScore > utf8Score + 2) return { text: sjis, encoding: 'shift_jis' }
  return { text: utf8, encoding: 'utf-8' }
}

export function normalizeJapaneseScriptChars(text: string): string {
  return Array.from(text.replaceAll('　', ''))
    .filter((char) => !/\s/u.test(char))
    .join('')
}

/** True when every script character is present once — no missing/extra sentences. */
export function chunksMatchScript(script: string, chunks: string[]): boolean {
  return normalizeJapaneseScriptChars(chunks.join('')) === normalizeJapaneseScriptChars(script)
}

export function expectedSpeechSecondsForChunk(text: string, lang: JapanesePromptLang = 'ja'): number {
  const chars = Math.max(1, Array.from(text).length)
  return chars / voiceLanguageInfo(lang).speechCharsPerSec + 0.7
}

/**
 * Hard cap before we treat the take as a T2S loop.
 * Wide on purpose: an expressive reading with the speaker's real phrase pauses runs well past the
 * bare speech estimate, and cutting it used to clip the last sentence. A true loop runs far longer.
 */
export function maxSpeechSecondsForChunk(text: string, lang: JapanesePromptLang = 'ja'): number {
  return expectedSpeechSecondsForChunk(text, lang) * 2.2 + 1.5
}

export function japaneseTtsFileName(
  now = new Date(),
  format: 'wav' | 'mp3' = 'mp3',
  lang: JapanesePromptLang = 'ja',
): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${voiceLanguageInfo(lang).filePrefix}_TTS_${stamp}.${format}`
}

/**
 * GPT-SoVITS prompt_text must match what is spoken in ref audio.
 * After we trim to ~8s, long pasted transcripts break clone accuracy — keep a duration-sized slice.
 */
export function alignJapanesePromptToDuration(
  text: string,
  durationSec: number,
  charsPerSec?: number,
  lang: JapanesePromptLang = 'ja',
): { prompt: string; aligned: boolean } {
  const info = voiceLanguageInfo(lang)
  const rate = charsPerSec ?? info.promptCharsPerSec
  const normalized = text
    .replaceAll('\r\n', '\n')
    .replaceAll('　', ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n+/g, info.spaced ? ' ' : '')
    .trim()
  if (!normalized) return { prompt: '', aligned: false }
  const chars = Array.from(normalized)
  const budget = Math.max(16, Math.floor(Math.max(3, durationSec) * rate))
  if (chars.length <= budget) return { prompt: normalized, aligned: false }

  const sentences = normalized
    .split(info.spaced ? /(?<=[.!?。！？])\s+/ : /(?<=[。！？!?])/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  let assembled = ''
  for (const sentence of sentences) {
    const next = assembled ? assembled + (info.spaced ? ' ' : '') + sentence : sentence
    if (Array.from(next).length <= budget) {
      assembled = next
      continue
    }
    break
  }
  if (assembled) return { prompt: assembled, aligned: true }
  return { prompt: chars.slice(0, budget).join('').trim(), aligned: true }
}

/** Short excerpt for script Preview (not full long chapters). */
export function previewJapaneseExcerpt(text: string, maxChars = 80, lang: JapanesePromptLang = 'ja'): string {
  const chunks = splitJapaneseTtsChunks(text.trim(), maxChars, lang)
  return chunks[0]?.trim() || text.trim().slice(0, maxChars)
}

export function emptyMasterVoice(): JapaneseMasterVoice {
  return {
    id: 'master',
    status: 'not_cloned',
    refAudioPath: null,
    refText: '',
    sourceTranscript: '',
    promptLang: 'ja',
    language: 'ja',
    sourceFileName: null,
    refDurationSec: null,
    previewPath: null,
    createdAt: null,
    updatedAt: null,
    selectedVoiceId: null,
  }
}

export function normalizePromptLang(value: unknown): JapanesePromptLang {
  if (value === 'en' || value === 'zh' || value === 'yue' || value === 'ko' || value === 'ja') return value
  return 'ja'
}

export function formatVoiceLabel(voice: Pick<JapaneseSavedVoice, 'number' | 'name'>): string {
  return `#${voice.number} · ${voice.name}`
}

/** `#12 · Kano · EN` — language shown so long-term libraries stay readable. */
export function formatVoiceLabelWithLanguage(
  voice: Pick<JapaneseSavedVoice, 'number' | 'name'> & { language?: JapanesePromptLang; promptLang?: JapanesePromptLang },
): string {
  const lang = voiceLanguageInfo(voice.language ?? voice.promptLang ?? 'ja')
  return `#${voice.number} · ${voice.name} · ${lang.shortLabel}`
}
