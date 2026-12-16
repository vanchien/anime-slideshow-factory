export const NAV = [
  { id: 'projects', label: 'Dự án' },
  { id: 'create', label: 'Tạo video' },
  { id: 'japaneseVoice', label: 'Giọng nói đa ngôn ngữ' },
  { id: 'soundEffects', label: 'Hiệu ứng âm thanh' },
  { id: 'exportVideo', label: 'Xuất video' },
  { id: 'settings', label: 'Cài đặt' },
] as const

export type ViewId = (typeof NAV)[number]['id']

export const VIEW_TITLE: Record<ViewId, string> = {
  projects: 'Dự án',
  create: 'Tạo video',
  japaneseVoice: 'Giọng nói đa ngôn ngữ',
  soundEffects: 'Hiệu ứng âm thanh',
  exportVideo: 'Xuất video',
  settings: 'Cài đặt',
}
