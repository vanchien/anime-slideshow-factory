/** Helpers for the free sound-effect library: license gate, duration, and Vietnamese notes. */

export type LibraryCandidate = {
  remoteId: string
  title: string
  fileName: string
  downloadUrl: string
  durationSec: number
  license: string
  sourceName: string
  sourceUrl: string
  description: string
}

const BLOCKED = /hitler|nazi|\bisis\b|porn|sex\b|hebrew|verse|sermon|podcast|interview/i

const WORDS: Array<[RegExp, string]> = [
  [/rain|rainfall|drizzle/i, 'mưa'],
  [/thunder/i, 'sấm'],
  [/wind/i, 'gió'],
  [/door/i, 'cửa'],
  [/footstep|steps|walk/i, 'bước chân'],
  [/bird|nightingale/i, 'chim'],
  [/fire|crackle/i, 'lửa'],
  [/bell|chime/i, 'chuông'],
  [/water|drip|stream|splash/i, 'nước'],
  [/horse/i, 'ngựa'],
  [/crowd|applause/i, 'đám đông'],
  [/keyboard|typing|type/i, 'gõ phím'],
  [/clock|tick/i, 'đồng hồ'],
  [/glass|shatter/i, 'kính vỡ'],
  [/horn/i, 'còi'],
  [/ocean|wave|sea/i, 'sóng biển'],
  [/cat|meow/i, 'mèo'],
  [/dog|bark/i, 'chó'],
  [/phone|ring/i, 'điện thoại'],
  [/click|button|switch/i, 'click'],
  [/book|page/i, 'sách'],
  [/knock/i, 'gõ cửa'],
  [/drawer/i, 'ngăn kéo'],
  [/boom|explos|impact|hit/i, 'va đập'],
  [/whoosh|swoosh/i, 'tiếng vút'],
  [/ambient|ambiance/i, 'không khí nền'],
  [/car|engine|motor/i, 'xe'],
  [/train/i, 'tàu'],
  [/sword|blade/i, 'kiếm'],
  [/laugh/i, 'cười'],
  [/cry|scream/i, 'tiếng kêu'],
]

export function isFreeLibraryLicense(license: string): boolean {
  const value = license.trim().toLowerCase()
  if (!value) return false
  if (value.includes('public domain') || value === 'pd' || value.includes('cc0') || value.includes('cc-zero')) return true
  if (value.includes('creativecommons.org/publicdomain/zero') || value.includes('creativecommons.org/publicdomain/mark')) {
    return true
  }
  return false
}

export function isBlockedLibraryText(text: string): boolean {
  return BLOCKED.test(text)
}

export function parseLibraryDuration(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string' || !value.trim()) return null
  const text = value.trim()
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text)
  const parts = text.split(':').map((part) => Number(part))
  if (parts.some((part) => !Number.isFinite(part))) return null
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return null
}

export function libraryDurationOk(seconds: number | null): seconds is number {
  return seconds != null && seconds >= 0.3 && seconds <= 30
}

export function vietnameseSoundTitle(raw: string): string {
  const cleaned = raw
    .replace(/^File:/i, '')
    .replace(/\.(ogg|oga|wav|mp3|flac|opus)$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const hit = WORDS.find(([pattern]) => pattern.test(cleaned))
  if (!hit) return cleaned.length < 4 ? `Hiệu ứng · ${cleaned}` : cleaned || 'Hiệu ứng âm thanh'
  const label = hit[1]
  return `${label.charAt(0).toUpperCase()}${label.slice(1)} · ${cleaned}`
}

export function libraryUseHint(title: string): string {
  const text = title.toLowerCase()
  if (/mưa|rain|sấm|thunder|gió|wind|sóng|ocean|không khí|ambient/.test(text)) {
    return 'Dùng làm tiếng nền cho cả cảnh, có thể để lặp.'
  }
  if (/bước|foot|cửa|door|gõ|knock|sách|book|ngăn|drawer/.test(text)) {
    return 'Dùng khi nhân vật di chuyển hoặc chạm vào đồ vật.'
  }
  if (/click|chuông|bell|điện thoại|phone|gõ phím|keyboard/.test(text)) {
    return 'Dùng cho thao tác ngắn, thông báo hoặc đồ dùng.'
  }
  if (/va đập|boom|nổ|explos|kiếm|sword|kính|glass/.test(text)) {
    return 'Dùng cho khoảnh khắc mạnh, va chạm hoặc cao trào.'
  }
  if (/chim|bird|mèo|cat|chó|dog|ngựa|horse/.test(text)) {
    return 'Dùng để gợi không gian hoặc sự xuất hiện của con vật.'
  }
  return 'Nghe thử rồi chọn nếu hợp với cảnh đang làm.'
}

export function libraryNote(input: {
  title: string
  durationSec: number
  license: string
  sourceName: string
  description: string
}): string {
  const heard = input.description.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  const heardText = heard ? ` Mô tả gốc: ${heard.slice(0, 160)}${heard.length > 160 ? '…' : ''}.` : ''
  const license = isFreeLibraryLicense(input.license) ? input.license : 'giấy phép tự do'
  return `${libraryUseHint(input.title)} Dài khoảng ${input.durationSec.toFixed(1)} giây.${heardText} Nguồn ${input.sourceName}, ${license}, dùng được không cần trả phí.`
}

export function libraryCategory(title: string): string {
  const text = `${title} ${vietnameseSoundTitle(title)}`.toLowerCase()
  if (/bird|chim|horse|ngựa|dog|chó|cat|mèo|animal/.test(text)) return 'animals'
  if (/boom|explos|impact|nổ|va đập/.test(text)) return 'booms'
  if (/bell|chuông|click|phone|điện thoại|keyboard|gõ phím|switch/.test(text)) return 'devices'
  if (/whoosh|vút/.test(text)) return 'whoosh'
  if (/rain|mưa|thunder|sấm|wind|gió|ocean|sóng/.test(text)) return 'weather'
  if (/door|cửa|foot|bước|book|sách|knock|gõ|drawer/.test(text)) return 'foley'
  return 'foley'
}
