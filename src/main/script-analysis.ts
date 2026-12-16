import { sanitizeSubtitleText } from '../shared/subtitles'

export type ProductionStage =
  | 'SCRIPT_ANALYSIS'
  | 'NARRATION_GENERATION'
  | 'IMAGE_PLANNING'
  | 'IMAGE_GENERATION'
  | 'TIMELINE_SYNC'
  | 'VIDEO_RENDER'
  | 'COMPLETED'
  | 'FAILED'
  | 'WAITING_USER_LOGIN'
  | 'WAITING_BUDGET'

export interface AnalyzedScene {
  sceneId: string
  chapterId: string
  chapterNumber: number
  chapterTitle: string
  number: number
  narrationText: string
  characters: string[]
  location: string
  timeLabel: string
  action: string
  emotion: string
  climax: boolean
  visualDescription: string
  imagePrompt: string
}

export interface ScriptAnalysisResult {
  chapters: Array<{ id: string; number: number; title: string; summary: string }>
  scenes: AnalyzedScene[]
  characterRefs: Record<string, string>
}

const LOCATION_MARKERS = [
  '学校',
  '教室',
  '廊下',
  '屋上',
  '家',
  '部屋',
  '公園',
  '街',
  '町',
  '駅',
  '海',
  '山',
  '森',
  '川',
  '神社',
  '寺',
  '店',
  'カフェ',
  '病院',
  '図書館',
  '図書館',
  '橋',
  '道',
  '夜の街',
]

const TIME_MARKERS = ['朝', '昼', '夕方', '夜', '深夜', '明け方', '正午', '午後', '午前', '黄昏']

const EMOTION_MARKERS: Array<[RegExp, string]> = [
  [/泣|涙|悲し|哀し/, '悲しみ'],
  [/笑|嬉|喜|楽し/, '喜び'],
  [/怒|憤|苛立/, '怒り'],
  [/怖|恐|不安|緊張/, '緊張'],
  [/驚|びっくり/, '驚き'],
  [/恋|好き|胸が/, 'ときめき'],
  [/静か|穏やか|安心/, '穏やか'],
]

const ACTION_MARKERS: Array<[RegExp, string]> = [
  [/走|駆け/, '走る'],
  [/歩|歩く/, '歩く'],
  [/立[ちつ]|立ち/, '立つ'],
  [/座|腰を下ろ/, '座る'],
  [/見|眺|見つ/, '見つめる'],
  [/話|言|囁|叫/, '話す'],
  [/戦|戦[いう]|斬|殴/, '戦う'],
  [/開|閉|扉/, '扉を扱う'],
  [/傘/, '傘を差す'],
  [/降[るり]|雨/, '雨が降る'],
]

const CLIMAX_MARKERS = /突然|いよいよ|ついに|決戦|最後|叫|爆発|崩壊|告白|キス|死|別れ/

const STYLE_LOCK =
  'anime 2D semi-realistic illustration, consistent character design, consistent face and hair and outfit, cinematic lighting, 16:9 widescreen, full HD composition, no text, no watermark, no logo, no subtitles'

/**
 * Long-form slideshow cadence (adaptive):
 * - short: ~12s/ảnh
 * - ≥1h: ~15s/ảnh
 * - ≥2h: ~18s/ảnh
 * Cap 480 ≈ 2h20 @ 18s — đủ đổi hình, vẫn khả thi tạo ảnh.
 */
export const SECONDS_PER_IMAGE = 12
export const MAX_IMAGES = 480

export function slideshowCadenceSeconds(audioSeconds: number): number {
  if (!Number.isFinite(audioSeconds) || audioSeconds <= 0) return SECONDS_PER_IMAGE
  if (audioSeconds >= 7200) return 18
  if (audioSeconds >= 3600) return 15
  return SECONDS_PER_IMAGE
}

export function estimateImageCountFromAudioSeconds(audioSeconds: number): number {
  if (!Number.isFinite(audioSeconds) || audioSeconds <= 0) return 1
  const cadence = slideshowCadenceSeconds(audioSeconds)
  return Math.max(1, Math.min(MAX_IMAGES, Math.round(audioSeconds / cadence)))
}

export function estimateImageCountFromScript(script: string): number {
  const chars = Array.from(script.replace(/\s+/g, '')).length
  if (chars === 0) return 100
  // Rough Japanese narration: ~5 chars/sec → images at adaptive cadence.
  const seconds = chars / 5
  return estimateImageCountFromAudioSeconds(seconds)
}

export function analyzeJapaneseScript(script: string, targetImageCount?: number): ScriptAnalysisResult {
  const normalized = script.replaceAll('\r\n', '\n').trim()
  if (!normalized) {
    return { chapters: [], scenes: [], characterRefs: {} }
  }

  const chapterBlocks = splitChapters(normalized)
  const target =
    typeof targetImageCount === 'number' && targetImageCount >= 1
      ? Math.min(MAX_IMAGES, Math.round(targetImageCount))
      : undefined

  const characterRefs: Record<string, string> = {}
  const chapters: ScriptAnalysisResult['chapters'] = []
  const scenes: AnalyzedScene[] = []
  let sceneNumber = 0

  for (const chapter of chapterBlocks) {
    const chapterId = `chplan_${chapter.number}`
    chapters.push({
      id: chapterId,
      number: chapter.number,
      title: chapter.title,
      summary: chapter.text.slice(0, 160),
    })
    const units = splitNarrationUnits(chapter.text)
    const grouped = groupIntoScenes(units, target ? Math.max(1, Math.ceil(target / chapterBlocks.length)) : undefined)
    for (const unit of grouped) {
      sceneNumber += 1
      const characters = detectCharacters(unit.text)
      for (const name of characters) {
        if (!characterRefs[name]) {
          characterRefs[name] =
            `Character Reference "${name}": Japanese anime protagonist, consistent face, hair, eyes, and outfit across every scene.`
        }
      }
      const location = detectLocation(unit.text) || chapter.defaultLocation || '室内'
      const timeLabel = detectTime(unit.text) || chapter.defaultTime || '昼'
      const action = detectAction(unit.text)
      const emotion = detectEmotion(unit.text)
      const climax = CLIMAX_MARKERS.test(unit.text) || unit.forceBreak
      const visualDescription = buildVisualDescription({
        narration: unit.text,
        characters,
        location,
        timeLabel,
        action,
        emotion,
        climax,
      })
      const refs = characters.map((name) => characterRefs[name]).filter(Boolean).join(' ')
      const beat = cleanNarrationMarkdown(unit.text).replace(/\s+/g, ' ').trim().slice(0, 160)
      const imagePrompt = [
        STYLE_LOCK,
        refs,
        `Ordered still ${sceneNumber}: match this story beat exactly, one clear focal moment.`,
        `Narration beat: ${beat}`,
        `Setting: ${location}. Time of day: ${timeLabel}.`,
        `Action: ${action}. Emotion: ${emotion}.`,
        visualDescription,
        climax ? 'Dramatic climax framing, strong composition.' : 'Natural storytelling framing.',
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 1900)

      scenes.push({
        sceneId: `scnplan_${sceneNumber}`,
        chapterId,
        chapterNumber: chapter.number,
        chapterTitle: chapter.title,
        number: sceneNumber,
        narrationText: cleanNarrationMarkdown(unit.text),
        characters,
        location,
        timeLabel,
        action,
        emotion,
        climax,
        visualDescription,
        imagePrompt,
      })
    }
  }

  return { chapters, scenes: mergeOrKeepScenes(scenes, target), characterRefs }
}

function mergeOrKeepScenes(scenes: AnalyzedScene[], target?: number): AnalyzedScene[] {
  if (!target || scenes.length <= target) return scenes
  // Too many scenes for target image budget: merge consecutive low-change scenes.
  const merged: AnalyzedScene[] = []
  let bucket: AnalyzedScene | undefined
  for (let index = 0; index < scenes.length; index += 1) {
    const scene = scenes[index]
    if (!scene) continue
    if (!bucket) {
      bucket = cloneScene(scene)
      continue
    }
    const samePlace = bucket.location === scene.location && bucket.timeLabel === scene.timeLabel
    const sameCast =
      bucket.characters.join('|') === scene.characters.join('|') && !scene.climax && !bucket.climax
    const canMerge = samePlace && sameCast && merged.length + 1 + (scenes.length - index) > target
    // Keep scenes short so long videos get enough image changes (~12s speech ≈ 60 JP chars).
    const mergedChars =
      Array.from(bucket.narrationText).length + Array.from(scene.narrationText).length
    if (canMerge && mergedChars < 160) {
      bucket.narrationText = `${bucket.narrationText}\n${scene.narrationText}`.trim()
      bucket.action = `${bucket.action} / ${scene.action}`
      bucket.emotion = scene.emotion || bucket.emotion
      bucket.visualDescription = `${bucket.visualDescription} Then: ${scene.visualDescription}`
    } else {
      merged.push(bucket)
      bucket = cloneScene(scene)
    }
    if (merged.length >= target - 1) {
      if (bucket) {
        const rest = scenes.slice(index + 1)
        for (const extra of rest) {
          if (!extra) continue
          bucket.narrationText = `${bucket.narrationText}\n${extra.narrationText}`.trim()
        }
        merged.push(bucket)
        bucket = undefined
      }
      break
    }
  }
  if (bucket) merged.push(bucket)
  return merged.map((scene, index) => ({
    ...cloneScene(scene),
    number: index + 1,
    sceneId: `scnplan_${index + 1}`,
  }))
}

function cloneScene(scene: AnalyzedScene): AnalyzedScene {
  return {
    sceneId: scene.sceneId,
    chapterId: scene.chapterId,
    chapterNumber: scene.chapterNumber,
    chapterTitle: scene.chapterTitle,
    number: scene.number,
    narrationText: scene.narrationText,
    characters: [...scene.characters],
    location: scene.location,
    timeLabel: scene.timeLabel,
    action: scene.action,
    emotion: scene.emotion,
    climax: scene.climax,
    visualDescription: scene.visualDescription,
    imagePrompt: scene.imagePrompt,
  }
}

function splitChapters(script: string): Array<{
  number: number
  title: string
  text: string
  defaultLocation: string
  defaultTime: string
}> {
  const lines = script.split('\n')
  const blocks: Array<{ title: string; lines: string[] }> = []
  let current: { title: string; lines: string[] } | null = null
  for (const line of lines) {
    // Only real chapter headings — not status HUD lines like 【進化可能性：測定不能】.
    const heading = line.match(
      /^\s*(第?[0-9０-９一二三四五六七八九十]+章|[Cc]hapter\s*\d+|【[^】]*章[^】]*】)\s*(.*)$/,
    )
    if (heading) {
      if (current && current.lines.some((item) => item.trim())) blocks.push(current)
      current = { title: line.trim().slice(0, 80) || `章 ${blocks.length + 1}`, lines: [] }
      continue
    }
    if (!current) current = { title: '第1章', lines: [] }
    current.lines.push(line)
  }
  if (current && current.lines.some((item) => item.trim())) blocks.push(current)
  if (blocks.length === 0) blocks.push({ title: '第1章', lines: [script] })
  return blocks.map((block, index) => {
    const text = block.lines.join('\n').trim()
    return {
      number: index + 1,
      title: block.title || `第${index + 1}章`,
      text,
      defaultLocation: detectLocation(text) || '室内',
      defaultTime: detectTime(text) || '昼',
    }
  })
}

function splitNarrationUnits(text: string): Array<{ text: string; forceBreak: boolean }> {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((item) => item.trim())
    .filter(Boolean)
  const units: Array<{ text: string; forceBreak: boolean }> = []
  for (const paragraph of paragraphs) {
    const sentences = paragraph
      .split(/(?<=[。！？…])/u)
      .map((item) => item.trim())
      .filter(Boolean)
    if (sentences.length === 0) continue
    let buffer = ''
    for (const sentence of sentences) {
      const next = buffer ? `${buffer}${sentence}` : sentence
      const breakOnSemantics =
        Boolean(detectLocation(sentence)) ||
        Boolean(detectTime(sentence)) ||
        CLIMAX_MARKERS.test(sentence) ||
        Array.from(next).length >= 90
      if (breakOnSemantics && buffer) {
        units.push({ text: buffer, forceBreak: CLIMAX_MARKERS.test(buffer) })
        buffer = sentence
      } else {
        buffer = next
      }
      if (Array.from(buffer).length >= 140) {
        units.push({ text: buffer, forceBreak: CLIMAX_MARKERS.test(buffer) })
        buffer = ''
      }
    }
    if (buffer) units.push({ text: buffer, forceBreak: CLIMAX_MARKERS.test(buffer) })
  }
  return units.length > 0 ? units : [{ text: text.trim(), forceBreak: false }]
}

function groupIntoScenes(
  units: Array<{ text: string; forceBreak: boolean }>,
  softTarget?: number,
): Array<{ text: string; forceBreak: boolean }> {
  if (!softTarget || units.length <= softTarget) return units
  const out: Array<{ text: string; forceBreak: boolean }> = []
  let bucket = ''
  let force = false
  const pack = Math.max(1, Math.ceil(units.length / softTarget))
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index]
    if (!unit) continue
    bucket = bucket ? `${bucket}\n${unit.text}` : unit.text
    force = force || unit.forceBreak
    const shouldFlush =
      force ||
      (index + 1) % pack === 0 ||
      index === units.length - 1 ||
      Boolean(detectLocation(unit.text)) ||
      Boolean(detectTime(unit.text))
    if (shouldFlush) {
      out.push({ text: bucket.trim(), forceBreak: force })
      bucket = ''
      force = false
    }
  }
  if (bucket.trim()) out.push({ text: bucket.trim(), forceBreak: force })
  return out
}

function detectLocation(text: string): string {
  for (const marker of LOCATION_MARKERS) {
    if (text.includes(marker)) return marker
  }
  return ''
}

function detectTime(text: string): string {
  for (const marker of TIME_MARKERS) {
    if (text.includes(marker)) return marker
  }
  return ''
}

function detectEmotion(text: string): string {
  for (const [pattern, label] of EMOTION_MARKERS) {
    if (pattern.test(text)) return label
  }
  return '落ち着き'
}

function detectAction(text: string): string {
  for (const [pattern, label] of ACTION_MARKERS) {
    if (pattern.test(text)) return label
  }
  return '語りの情景'
}

function detectCharacters(text: string): string[] {
  const names = new Set<string>()
  const patterns = [
    /([一-龯ぁ-んァ-ヶー]{2,8})(?:は|が|を|も|の)/g,
    /「([^」]{1,12})」/g,
  ]
  for (const pattern of patterns) {
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text))) {
      const raw = match[1]?.trim()
      if (!raw) continue
      if (raw.length < 2 || raw.length > 8) continue
      if (/^(それ|あれ|これ|どこ|なに|何|私|僕|俺|彼女|彼|みんな|人々)$/.test(raw)) continue
      if (LOCATION_MARKERS.includes(raw) || TIME_MARKERS.includes(raw)) continue
      names.add(raw)
      if (names.size >= 4) break
    }
  }
  return [...names]
}

function buildVisualDescription(input: {
  narration: string
  characters: string[]
  location: string
  timeLabel: string
  action: string
  emotion: string
  climax: boolean
}): string {
  const cast = input.characters.length > 0 ? input.characters.join(', ') : 'narrated figures'
  return `Illustrate the story beat: ${input.narration.slice(0, 180)}. Characters: ${cast}. Location ${input.location} at ${input.timeLabel}. They ${input.action} with ${input.emotion}.${input.climax ? ' Peak dramatic moment.' : ''}`
}

function cleanNarrationMarkdown(text: string): string {
  return sanitizeSubtitleText(text)
}
