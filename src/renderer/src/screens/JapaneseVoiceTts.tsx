import { useEffect, useRef, useState } from 'react'
import {
  formatLearnEta,
  formatVoiceLabel,
  formatVoiceLabelWithLanguage,
  formatVoiceLearnScore,
  normalizePromptLang,
  voiceLanguageInfo,
  VOICE_LANGUAGES,
  DEFAULT_TTS_SETTINGS,
  normalizeTtsSettings,
  type JapaneseVoiceModel,
  type TtsVoiceSettings,
  VOICE_LEARN_MATCH_TARGET,
  VOICE_LEARN_PRINCIPLES,
  type JapaneseGenerateProgress,
  type JapanesePromptLang,
  type JapaneseSavedVoice,
  type JapaneseVoiceEngineStatus,
  type JapaneseVoiceJob,
  type JapaneseVoiceMode,
  type VoiceLearnProgress,
  type VoiceLearnReport,
} from '../../../shared/japanese-voice-tts'
import { VOICE_COLORS, VOICE_FILTERS, type VoiceColorId, type VoiceFilterId } from '../../../shared/voice-color'

const TTS_SETTINGS_KEY = 'asf.tts.settings'

function loadTtsSettings(): TtsVoiceSettings {
  try {
    return normalizeTtsSettings(JSON.parse(localStorage.getItem(TTS_SETTINGS_KEY) ?? 'null'))
  } catch {
    return DEFAULT_TTS_SETTINGS
  }
}

function saveTtsSettings(next: TtsVoiceSettings): TtsVoiceSettings {
  const normalized = normalizeTtsSettings(next)
  try {
    localStorage.setItem(TTS_SETTINGS_KEY, JSON.stringify(normalized))
  } catch {
    // settings still apply for this session
  }
  return normalized
}

const GENERATE_STEPS = [
  'Nhập file TXT hoặc dán toàn bộ kịch bản',
  'Chuẩn hóa chữ và dấu câu theo ngôn ngữ của giọng đã lưu',
  'Mỗi câu đọc riêng để giữ ngắt nghỉ và ngữ điệu',
  'Đọc lần lượt từng câu',
  'Lưu audio từng câu ngay khi đọc xong',
  'Ghép theo đúng thứ tự, chèn quãng nghỉ đúng câu, xuất một file',
] as const

const AUTO_LEARN_KEY = 'asf.japaneseVoice.autoLearnOnPick'
const VOICE_LANGUAGE_KEY = 'asf.japaneseVoice.language'

function loadVoiceLanguage(): JapanesePromptLang {
  try {
    return normalizePromptLang(localStorage.getItem(VOICE_LANGUAGE_KEY))
  } catch {
    return 'ja'
  }
}

function generateStepIndex(progress: JapaneseGenerateProgress | null, hasScript: boolean, done: boolean): number {
  if (done) return 6
  if (!progress) return hasScript ? 1 : 0
  if (progress.stage === 'normalize') return 2
  if (progress.stage === 'split') return 3
  if (progress.stage === 'queue') return 4
  if (progress.stage === 'gpu') return 5
  return 6
}

export function JapaneseVoiceTtsScreen() {
  const [status, setStatus] = useState<JapaneseVoiceEngineStatus | null>(null)
  const [transcript, setTranscript] = useState('')
  // Language of the voice being learned/cloned — chosen BEFORE adding audio and saved with the voice.
  const [voiceLanguage, setVoiceLanguageState] = useState<JapanesePromptLang>(loadVoiceLanguage)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [libraryFilter, setLibraryFilter] = useState<'all' | JapanesePromptLang>('all')
  const [voiceName, setVoiceName] = useState('')
  const [samplePath, setSamplePath] = useState<string | null>(null)
  const [sampleName, setSampleName] = useState<string | null>(null)
  const [sampleSize, setSampleSize] = useState<number | null>(null)
  const [script, setScript] = useState('')
  const [mode, setMode] = useState<JapaneseVoiceMode>('original')
  const [ttsSettings, setTtsSettings] = useState<TtsVoiceSettings>(loadTtsSettings)
  const [speed, setSpeed] = useState('1.0')
  const [format, setFormat] = useState<'mp3' | 'wav'>('mp3')
  const [busy, setBusy] = useState(false)
  const [busyKind, setBusyKind] = useState<'clone' | 'asr' | 'preview' | 'engine' | 'learn' | 'other' | null>(
    null,
  )
  const [engineStarting, setEngineStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [lastJob, setLastJob] = useState<JapaneseVoiceJob | null>(null)
  const [progress, setProgress] = useState<JapaneseGenerateProgress | null>(null)
  const [learnProgress, setLearnProgress] = useState<VoiceLearnProgress | null>(null)
  const [learnReport, setLearnReport] = useState<VoiceLearnReport | null>(null)
  const [autoLearnOnPick, setAutoLearnOnPick] = useState(() => {
    try {
      const raw = localStorage.getItem(AUTO_LEARN_KEY)
      if (raw === null) return true
      return raw !== '0' && raw !== 'false'
    } catch {
      return true
    }
  })
  const alertRef = useRef<HTMLDivElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const generatingRef = useRef(false)
  const learningRef = useRef(false)

  const showError = (message: string) => {
    generatingRef.current = false
    learningRef.current = false
    setProgress(null)
    setLearnProgress(null)
    setError(message)
    setNote(null)
    window.requestAnimationFrame(() => {
      alertRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    })
  }

  const playPreview = (dataUrl: string) => {
    setPreview(dataUrl)
    window.requestAnimationFrame(() => {
      const el = audioRef.current
      if (!el) return
      el.load()
      void el.play().catch(() => {
        // autoplay may be blocked until user gesture
      })
    })
  }

  const setVoiceLanguage = (lang: JapanesePromptLang) => {
    setVoiceLanguageState(lang)
    try {
      localStorage.setItem(VOICE_LANGUAGE_KEY, lang)
    } catch {
      // ignore
    }
  }

  // The name field is for the NEW voice the user wants to save — never auto-filled from the library.
  const applyStatus = (data: JapaneseVoiceEngineStatus) => {
    setStatus(data)
  }

  const refresh = async () => {
    const result = await window.asf!.japaneseVoice.status()
    if (!result.ok) {
      showError(result.error.message)
      return
    }
    applyStatus(result.data)
  }

  useEffect(() => {
    let cancelled = false
    const tick = async () => {
      const result = await window.asf!.japaneseVoice.status()
      if (cancelled || !result.ok) return
      applyStatus(result.data)
    }
    const boot = async () => {
      await tick()
      if (cancelled) return
      setEngineStarting(true)
      setError(null)
      setNote('Đang khởi động GPT-SoVITS (tải model, khoảng 1–2 phút)…')
      const result = await window.asf!.japaneseVoice.startEngine()
      if (cancelled) return
      setEngineStarting(false)
      if (!result.ok) return showError(result.error.message)
      applyStatus(result.data)
      if (result.data.running) {
        setError(null)
        setNote('Bộ máy giọng đang chạy. Có thể thêm audio, học giọng hoặc nghe thử.')
        return
      }
      showError(result.data.detail || 'Bộ máy giọng chưa sẵn sàng.')
    }
    void boot()
    const timer = window.setInterval(() => {
      void tick()
    }, 2500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    return window.asf!.japaneseVoice.onGenerateProgress((next) => {
      if (!generatingRef.current) return
      setProgress(next)
      setNote(next.detail)
    })
  }, [])

  useEffect(() => {
    return window.asf!.japaneseVoice.onLearnProgress((next) => {
      if (!learningRef.current) return
      setLearnProgress(next)
      setNote(next.detail)
    })
  }, [])

  const startEngine = async () => {
    setEngineStarting(true)
    setBusyKind('engine')
    setError(null)
    setNote('Đang khởi động GPT-SoVITS (tải model, khoảng 1–2 phút)…')
    const result = await window.asf!.japaneseVoice.startEngine()
    setEngineStarting(false)
    setBusyKind(null)
    if (!result.ok) return showError(result.error.message)
    applyStatus(result.data)
    if (!result.data.running) {
      return showError(result.data.detail || 'Bộ máy giọng chưa sẵn sàng.')
    }
    setNote('Bộ máy giọng đang chạy. Có thể thêm audio, học giọng hoặc nghe thử.')
  }

  const ensureEngineReady = async () => {
    if (status?.running) return true
    setBusyKind('engine')
    setNote('Đang khởi động GPT-SoVITS (tải model, khoảng 1–2 phút)…')
    const result = await window.asf!.japaneseVoice.startEngine()
    if (!result.ok) {
      showError(result.error.message)
      return false
    }
    setStatus(result.data)
    if (!result.data.running) {
      showError(result.data.detail || 'Bộ máy giọng chưa sẵn sàng. Bấm «Khởi động bộ máy».')
      return false
    }
    return true
  }

  const runLearnVoice = async (
    filePath: string | undefined,
    fileName: string | undefined,
    name: string,
    language: JapanesePromptLang,
    continueVoiceId?: string,
  ) => {
    setBusy(true)
    setError(null)
    setPreview(null)
    setLearnReport(null)
    if (!(await ensureEngineReady())) {
      setBusy(false)
      setBusyKind(null)
      return
    }
    learningRef.current = true
    setBusyKind('learn')
    setLearnProgress({
      stage: 'probe',
      current: 0,
      total: 1,
      percent: 2,
      detail: continueVoiceId
        ? 'Học tiếp giọng đã lưu đến ≥95%…'
        : `AI Agent học giọng «${name}» bằng ${voiceLanguageInfo(language).label} (tự nhận lời, không cần nhập transcript)…`,
      etaSec: undefined,
      elapsedSec: 0,
    })
    setNote(
      continueVoiceId
        ? 'Đang học tiếp + đối chiếu đến ≥95%. Theo dõi % / vòng; Windows báo khi xong.'
        : 'AI Agent đang học + tự đối chiếu. Không cần Transcript mẫu — theo dõi % / ETA; Windows báo khi xong.',
    )
    const result = await window.asf!.japaneseVoice.learnVoice({
      filePath,
      fileName,
      name,
      language,
      continueVoiceId,
    })
    learningRef.current = false
    setBusy(false)
    setBusyKind(null)
    if (!result.ok) {
      setLearnProgress(null)
      return showError(result.error.message)
    }
    setStatus(result.data)
    setLearnReport(result.data.learnReport)
    setLearnProgress({
      stage: 'done',
      current: 1,
      total: 1,
      percent: 100,
      detail: result.data.learnReport.verified
        ? 'Học xong — đã đối chiếu đạt ngưỡng.'
        : 'Đã lưu bản tốt nhất — checklist chưa đạt hết.',
      matchScore: result.data.learnReport.matchScore,
      bestOverall: result.data.learnReport.primary.scores.overall,
      elapsedSec: result.data.learnReport.elapsedSec,
      etaSec: 0,
    })
    setTranscript(result.data.learnReport.primary.transcript || result.data.master.refText || '')
    setVoiceLanguage(result.data.master.language)
    const meta = result.data.cloneMeta
    const saved = result.data.voices.find((voice) => voice.id === meta.voiceId)
    const label = saved ? formatVoiceLabelWithLanguage(saved) : `#${meta.voiceNumber}`
    const overall = formatVoiceLearnScore(result.data.learnReport.primary.scores.overall)
    const match = formatVoiceLearnScore(result.data.learnReport.matchScore)
    const elapsed = formatLearnEta(result.data.learnReport.elapsedSec)
    if (meta.previewOk && meta.previewBase64) {
      setError(null)
      playPreview(`data:audio/wav;base64,${meta.previewBase64}`)
    } else if (meta.previewError) {
      setError(`Nghe thử: ${meta.previewError}`)
    }
    if (meta.learnImproved === false) {
      setNote(
        `${label}: lần học này ${formatVoiceLearnScore(meta.learnAttemptScore ?? 0)} chưa vượt bản đã lưu ${formatVoiceLearnScore(meta.learnPreviousScore ?? 0)} — GIỮ bản cũ. Thử file khác/rõ hơn (một người nói, ít nhạc nền) rồi bấm «Học tiếp» lần nữa.`,
      )
      return
    }
    if (result.data.learnReport.verified) {
      setNote(
        `Xong ${label} · khớp ${match} · nguyên tắc ${overall} · ${meta.auxClips ?? 0} đoạn phụ · mất ${elapsed}. Đã thông báo hệ thống.`,
      )
      return
    }
    setNote(
      `Đã lưu ${label} (bản tốt nhất) · khớp ${match} < ngưỡng ${formatVoiceLearnScore(VOICE_LEARN_MATCH_TARGET)}. Xem checklist đối chiếu bên dưới — nên học lại với audio dài/rõ hơn.`,
    )
  }

  /** The saved voice with exactly the name + language typed above (null = a brand-new voice). */
  const voiceByForm = (): JapaneseSavedVoice | null => {
    const typed = voiceName.trim().toLowerCase()
    if (!typed) return null
    return (
      (status?.voices ?? []).find(
        (voice) => voice.language === voiceLanguage && voice.name.trim().toLowerCase() === typed,
      ) ?? null
    )
  }

  /**
   * Target of the explicit «Học tiếp» button: the voice named in the form, or — only when the name
   * box is empty — the voice selected in the list. A new name never falls back to another voice.
   */
  const continueTarget = (): JapaneseSavedVoice | null => {
    const byName = voiceByForm()
    if (byName) return byName
    if (voiceName.trim()) return null
    return (status?.voices ?? []).find((voice) => voice.id === status?.selectedVoiceId) ?? null
  }

  /** Typing the name of a saved voice must never silently touch it — ask first. */
  const confirmContinueExisting = (voice: JapaneseSavedVoice): boolean =>
    window.confirm(
      `Đã có giọng #${voice.number} «${voice.name}» (${voiceLanguageInfo(voice.language).shortLabel}).\n\nHọc tiếp giọng này? (Chỉ thay giọng đã lưu nếu kết quả khớp cao hơn.)\n\nBấm Hủy rồi đặt tên khác nếu bạn muốn tạo giọng MỚI.`,
    )

  /** Name + language must be chosen first when creating a NEW voice. */
  const validateNewVoiceForm = (): string | null => {
    if (!voiceName.trim()) return 'Nhập TÊN giọng và chọn NGÔN NGỮ trước, rồi mới thêm file audio.'
    return null
  }

  const pickSample = async () => {
    // Existing voice (same name) → this audio is «Học tiếp» for it, not a new voice.
    const target = voiceByForm()
    if (target) {
      if (!confirmContinueExisting(target)) {
        setNote('Đã hủy — giọng đã lưu giữ nguyên. Đặt tên khác để tạo giọng mới.')
        return
      }
    } else {
      const formIssue = validateNewVoiceForm()
      if (formIssue) return showError(formIssue)
    }
    setBusy(true)
    setBusyKind('other')
    setError(null)
    const result = await window.asf!.japaneseVoice.pickSample()
    if (!result.ok) {
      setBusy(false)
      setBusyKind(null)
      if (result.error.message.includes('hủy')) {
        setNote('Đã hủy chọn file.')
        return
      }
      return showError(result.error.message)
    }
    const nextName = target?.name ?? voiceName.trim()
    const nextLanguage = target?.language ?? voiceLanguage
    if (target) {
      setVoiceName(target.name)
      setVoiceLanguage(target.language)
    }
    setSamplePath(result.data.filePath)
    setSampleName(result.data.fileName)
    setSampleSize(result.data.sizeBytes)
    setTranscript('')
    setLearnReport(null)
    setLearnProgress(null)

    if (autoLearnOnPick || target) {
      // Name + language are already chosen → clone and save straight away under them.
      // A saved voice always learns on top of itself (Học tiếp), never as a duplicate.
      setBusy(false)
      setBusyKind(null)
      setNote(
        target
          ? `Đã chọn ${result.data.fileName}. Học tiếp giọng #${target.number} «${nextName}» — chỉ thay khi khớp cao hơn…`
          : `Đã chọn ${result.data.fileName}. AI Agent học giọng «${nextName}» (${voiceLanguageInfo(nextLanguage).label}) và tự lưu…`,
      )
      await runLearnVoice(result.data.filePath, result.data.fileName, nextName, nextLanguage, target?.id)
      return
    }

    // Best-effort ASR for advanced manual clone — AI Agent learn does not need this.
    setBusyKind('asr')
    setNote(`Đã chọn ${result.data.fileName}. Đang tự nhận transcript nền (không bắt buộc)…`)
    const asr = await window.asf!.japaneseVoice.transcribeSample({
      filePath: result.data.filePath,
      language: nextLanguage,
    })
    if (asr.ok) setTranscript(asr.data.text)
    setBusy(false)
    setBusyKind(null)
    if (asr.ok && asr.data.languageWarning) {
      showError(asr.data.languageWarning)
      return
    }
    setNote(
      asr.ok
        ? `Đã chọn ${result.data.fileName} · transcript nền sẵn. Bấm «AI Agent học giọng» — sẽ lưu «${nextName}» (${voiceLanguageInfo(nextLanguage).shortLabel}).`
        : `Đã chọn ${result.data.fileName}. Bấm «AI Agent học giọng» — agent tự nhận lời + học, không cần Transcript mẫu.`,
    )
  }

  const learnVoice = async () => {
    if (!samplePath || !sampleName) return showError('Hãy bấm «Chọn MP3/WAV» — ưu tiên file narrate dài.')
    const target = voiceByForm()
    if (target) {
      if (!confirmContinueExisting(target)) {
        setNote('Đã hủy — giọng đã lưu giữ nguyên. Đặt tên khác để tạo giọng mới.')
        return
      }
    } else {
      const formIssue = validateNewVoiceForm()
      if (formIssue) return showError(formIssue)
    }
    await runLearnVoice(
      samplePath,
      sampleName,
      target?.name ?? voiceName.trim(),
      target?.language ?? voiceLanguage,
      target?.id,
    )
  }

  const focusSavedVoice = async (voice: JapaneseSavedVoice): Promise<boolean> => {
    setVoiceName(voice.name)
    setVoiceLanguage(voice.language)
    if (status?.selectedVoiceId === voice.id) return true
    const result = await window.asf!.japaneseVoice.selectVoice({ id: voice.id })
    if (!result.ok) {
      showError(result.error.message)
      return false
    }
    setStatus(result.data)
    return true
  }

  const continueLearnVoice = async () => {
    const selected = continueTarget()
    if (!selected) {
      return showError('Chọn giọng đã học trong danh sách (hoặc gõ đúng tên giọng đó), rồi bấm «Học tiếp ≥95%».')
    }
    // Always pick audio for this exact voice. A file left over from another voice is never reused.
    await relearnVoice(selected)
  }

  const autoTranscript = async () => {
    if (!samplePath) return showError('Hãy chọn MP3/WAV trước.')
    setBusy(true)
    setBusyKind('asr')
    setError(null)
    setNote('Đang nhận transcript từ audio mẫu…')
    const asr = await window.asf!.japaneseVoice.transcribeSample({ filePath: samplePath, language: voiceLanguage })
    setBusy(false)
    setBusyKind(null)
    if (!asr.ok) return showError(asr.error.message)
    setTranscript(asr.data.text)
    if (asr.data.languageWarning) return showError(asr.data.languageWarning)
    setNote(`Transcript OK (${asr.data.language}). Chỉ cần nếu Clone tay; AI Agent không bắt buộc.`)
  }

  const toggleAutoLearnOnPick = (checked: boolean) => {
    setAutoLearnOnPick(checked)
    try {
      localStorage.setItem(AUTO_LEARN_KEY, checked ? '1' : '0')
    } catch {
      // ignore
    }
  }

  const cloneVoice = async () => {
    if (!samplePath || !sampleName) return showError('Hãy bấm «Chọn MP3/WAV» trước.')
    if (!voiceName.trim()) return showError('Nhập tên giọng để lưu (hiện trong list xổ xuống khi tạo audio).')
    if (!transcript.trim()) {
      return showError(`Nhập transcript ${voiceLanguageInfo(voiceLanguage).label} đúng nội dung file mẫu, rồi Clone.`)
    }
    const formIssue = validateNewVoiceForm()
    if (formIssue) return showError(formIssue)
    setBusy(true)
    setError(null)
    setPreview(null)
    if (!(await ensureEngineReady())) {
      setBusy(false)
      setBusyKind(null)
      return
    }
    setBusyKind('clone')
    setNote(`Đang clone và lưu «${voiceName.trim()}»…`)
    const result = await window.asf!.japaneseVoice.clone({
      filePath: samplePath,
      fileName: sampleName,
      transcript: transcript.trim(),
      name: voiceName.trim(),
      language: voiceLanguage,
    })
    setBusy(false)
    setBusyKind(null)
    if (!result.ok) return showError(result.error.message)
    setStatus(result.data)
    const meta = result.data.cloneMeta
    const saved = result.data.voices.find((voice) => voice.id === meta.voiceId)
    const label = saved ? formatVoiceLabelWithLanguage(saved) : `#${meta.voiceNumber}`
    const durationLabel = `${meta.durationSec.toFixed(1)}s`
    if (result.data.master.status !== 'ready') {
      return showError('Clone chưa sẵn sàng. Thử chọn lại file mẫu.')
    }
    const alignNote = meta.promptAligned ? ' · transcript đã cắt khớp audio' : ''
    if (meta.previewOk && meta.previewBase64) {
      setError(null)
      playPreview(`data:audio/wav;base64,${meta.previewBase64}`)
      setNote(
        `Đã lưu ${label} · ${durationLabel}${alignNote}. Clone đang đọc đúng lời mẫu — so 1:1 với «Nghe mẫu gốc».`,
      )
      return
    }
    if (!result.data.running) {
      setError(null)
      setNote(
        `Đã lưu ${label} · ${durationLabel}${alignNote}. Bộ máy giọng chưa chạy — bấm «Khởi động bộ máy» rồi nghe thử.`,
      )
      return
    }
    setError(`Nghe thử thất bại: ${meta.previewError ?? 'không rõ lỗi'}`)
    setNote(`Đã lưu ${label} · ${durationLabel}${alignNote}. Vẫn chọn được trong list; bấm Nghe thử lại sau.`)
  }

  const selectVoice = async (id: string) => {
    if (!id || busy) return
    if (id === status?.selectedVoiceId) return
    setBusy(true)
    setError(null)
    setPreview(null)
    setNote('Đang chọn giọng…')
    const result = await window.asf!.japaneseVoice.selectVoice({ id })
    setBusy(false)
    if (!result.ok) return showError(result.error.message)
    setStatus(result.data)
    const selected = result.data.voices.find((voice) => voice.id === id)
    if (selected) {
      setVoiceName(selected.name)
      setVoiceLanguage(selected.language)
    }
    setNote(
      selected
        ? `Đã chọn ${formatVoiceLabelWithLanguage(selected)} — kịch bản phải bằng ${voiceLanguageInfo(selected.language).label}. Bấm «Nghe mẫu gốc» rồi «Nghe thử clone» để so.`
        : 'Đã chọn giọng.',
    )
  }

  const updateTtsSettings = (patch: Partial<Omit<TtsVoiceSettings, 'effects'>>) => {
    setTtsSettings((previous) => saveTtsSettings({ ...previous, ...patch }))
  }
  const updateTtsEffects = (patch: Partial<TtsVoiceSettings['effects']>) => {
    setTtsSettings((previous) => saveTtsSettings({ ...previous, effects: { ...previous.effects, ...patch } }))
  }
  const resetTtsSettings = () => {
    setTtsSettings(saveTtsSettings(DEFAULT_TTS_SETTINGS))
    setMode('original')
    setSpeed('1')
  }
  const activeEffectCount =
    (ttsSettings.effects.filter !== 'none' ? 1 : 0) +
    (ttsSettings.effects.noise > 0 ? 1 : 0) +
    (ttsSettings.effects.space > 0 ? 1 : 0) +
    (ttsSettings.effects.distance > 0 ? 1 : 0)

  const runPreview = async (fromScript: boolean) => {
    setBusy(true)
    setError(null)
    if (!(await ensureEngineReady())) {
      setBusy(false)
      setBusyKind(null)
      return
    }
    setBusyKind('preview')
    setNote(fromScript ? 'Đang tạo preview đoạn đầu kịch bản…' : 'Đang tạo Nghe thử giọng…')
    const result = await window.asf!.japaneseVoice.preview({
      mode,
      speed: Number(speed) || 1,
      text: fromScript && script.trim() ? script.trim() : undefined,
      settings: fromScript ? ttsSettings : undefined,
    })
    setBusy(false)
    setBusyKind(null)
    if (!result.ok) return showError(result.error.message)
    playPreview(`data:audio/wav;base64,${result.data.base64}`)
    const selected = status?.voices.find((voice) => voice.id === status.selectedVoiceId)
    setNote(
      fromScript
        ? `Nghe thử kịch bản OK${selected ? ` · ${formatVoiceLabel(selected)}` : ''}`
        : `Nghe thử clone OK${selected ? ` · ${formatVoiceLabel(selected)}` : ''} · cùng lời với «Nghe mẫu gốc». Giọng cũ cần Clone lại.`,
    )
  }

  const playReference = async () => {
    if (!selectedId) return showError('Chọn giọng trong list trước.')
    setBusy(true)
    setError(null)
    setNote('Đang phát mẫu gốc đã khóa…')
    const result = await window.asf!.japaneseVoice.playReference({ id: selectedId })
    setBusy(false)
    if (!result.ok) return showError(result.error.message)
    playPreview(`data:audio/wav;base64,${result.data.base64}`)
    const selected = voices.find((voice) => voice.id === selectedId)
    setNote(`Đang phát mẫu gốc${selected ? ` · ${formatVoiceLabel(selected)}` : ''} (8s đã cắt).`)
  }

  const importTxt = async () => {
    setBusy(true)
    setBusyKind('other')
    setError(null)
    const result = await window.asf!.japaneseVoice.importScript()
    setBusy(false)
    setBusyKind(null)
    if (!result.ok) {
      if (/hủy/i.test(result.error.message)) return
      return showError(result.error.message)
    }
    setLastJob(null)
    setProgress(null)
    setScript(result.data.text)
    setNote(
      `Đã nhập TXT: ${result.data.fileName} (${result.data.encoding}) · ${Array.from(result.data.text).length} ký tự.`,
    )
  }

  const generate = async () => {
    if (!script.trim()) return showError(`Nhập kịch bản ${voiceLanguageInfo(selectedLanguage).label}.`)
    if (!status?.selectedVoiceId) return showError('Chọn giọng clone trong list xổ xuống trước khi tạo audio.')
    setBusy(true)
    setError(null)
    setLastJob(null)
    setProgress(null)
    generatingRef.current = true
    if (!(await ensureEngineReady())) {
      generatingRef.current = false
      setBusy(false)
      setBusyKind(null)
      return
    }
    setBusyKind('other')
    setNote('Đang đọc từng câu…')
    const result = await window.asf!.japaneseVoice.generate({
      text: script,
      mode,
      speed: Number(speed) || 1,
      format,
      settings: ttsSettings,
    })
    generatingRef.current = false
    setBusy(false)
    setBusyKind(null)
    if (!result.ok) return showError(result.error.message)
    setLastJob(result.data)
    setProgress({
      stage: 'done',
      current: result.data.chunkCount,
      total: result.data.chunkCount,
      detail: 'Đã ghép xong · sẵn sàng xuất một file.',
    })
    const voiceLabel = result.data.voiceNumber != null ? ` · giọng #${result.data.voiceNumber}` : ''
    setNote(
      `Đã đọc hết kịch bản${voiceLabel} · ${result.data.chunkCount} đoạn · ${Math.round(result.data.durationMs / 1000)}s${
        result.data.coverageOk ? ' · đủ chữ, không thừa câu' : ''
      }. Bấm «Tải audio xuống» để lưu một file.`,
    )
  }

  const download = async () => {
    if (!lastJob) return
    setBusy(true)
    setError(null)
    const result = await window.asf!.japaneseVoice.download({ id: lastJob.id })
    setBusy(false)
    if (!result.ok) return showError(result.error.message)
    setNote(`Đã lưu: ${result.data.filePath}`)
  }

  const startEditName = (voice: { id: string; name: string }) => {
    setEditingId(voice.id)
    setEditName(voice.name)
  }

  const saveVoiceName = async (id: string) => {
    const name = editName.trim()
    if (!name) return showError('Tên giọng không được trống.')
    setBusy(true)
    setError(null)
    const result = await window.asf!.japaneseVoice.renameVoice({ id, name })
    setBusy(false)
    if (!result.ok) return showError(result.error.message)
    setStatus(result.data)
    setEditingId(null)
    if (id === result.data.selectedVoiceId) setVoiceName(name)
    setNote(`Đã đổi tên thành «${name}».`)
  }

  const deleteVoiceById = async (id: string) => {
    const target = status?.voices.find((voice) => voice.id === id)
    const label = target ? formatVoiceLabelWithLanguage(target) : 'giọng này'
    if (!window.confirm(`Xóa vĩnh viễn ${label}? Không thể hoàn tác.`)) return
    setBusy(true)
    setError(null)
    const result = await window.asf!.japaneseVoice.deleteVoice({ id })
    setBusy(false)
    if (!result.ok) return showError(result.error.message)
    setStatus(result.data)
    setPreview(null)
    if (editingId === id) setEditingId(null)
    setNote(`Đã xóa ${label}.`)
  }

  const playVoiceReference = async (id: string) => {
    setBusy(true)
    setError(null)
    const result = await window.asf!.japaneseVoice.playReference({ id })
    setBusy(false)
    if (!result.ok) return showError(result.error.message)
    playPreview(`data:audio/wav;base64,${result.data.base64}`)
    setNote('Đang phát mẫu gốc của giọng đã chọn.')
  }

  /** «Học tiếp»: choose an audio file (same or new) and keep learning on top of the saved voice automatically. */
  const relearnVoice = async (voice: JapaneseSavedVoice) => {
    const label = `#${voice.number} «${voice.name}» (${voiceLanguageInfo(voice.language).label})`
    if (
      !window.confirm(
        `Học tiếp đúng giọng ${label}?\n\nChỉ chọn audio của cùng người nói và đúng ngôn ngữ này. File của giọng khác hoặc tiếng khác sẽ bị từ chối. Không tạo giọng trùng.`,
      )
    ) {
      setNote(`Đã hủy học tiếp ${label}. Giọng giữ nguyên.`)
      return
    }
    if (!(await focusSavedVoice(voice))) return
    setBusy(true)
    setBusyKind('other')
    setError(null)
    const picked = await window.asf!.japaneseVoice.pickSample()
    setBusy(false)
    setBusyKind(null)
    if (!picked.ok) {
      if (picked.error.message.includes('hủy')) {
        setNote('Đã hủy chọn file — giọng giữ nguyên.')
        return
      }
      return showError(picked.error.message)
    }
    setSamplePath(picked.data.filePath)
    setSampleName(picked.data.fileName)
    setSampleSize(picked.data.sizeBytes)
    setNote(
      `Đã chọn ${picked.data.fileName}. Học tiếp trên giọng #${voice.number} «${voice.name}» — chỉ thay giọng đã lưu nếu khớp cao hơn.`,
    )
    await runLearnVoice(picked.data.filePath, picked.data.fileName, voice.name, voice.language, voice.id)
  }

  /** «Huấn luyện sâu»: fine-tune a model on this speaker (GPU). The new model is kept only when it sounds closer. */
  const trainVoice = async (voice: JapaneseSavedVoice) => {
    const again = Boolean(voice.finetune)
    const label = `#${voice.number} «${voice.name}» (${voiceLanguageInfo(voice.language).label})`
    const start = window.confirm(
      `${again ? 'Học lại sâu' : 'Huấn luyện sâu'} đúng giọng ${label} trên GPU (khoảng 5–10 phút).\n\n` +
        'Chỉ dùng audio của giọng này. File thêm phải cùng người nói và đúng ngôn ngữ. Giọng khác trong danh sách không bị đổi.\n\n' +
        'AI chép lời audio gốc, cắt thành từng câu trọn vẹn rồi huấn luyện model riêng để học ngữ điệu, nhịp và chỗ ngắt câu của người nói. ' +
        'Xong sẽ so với câu thật chưa dùng để học: chỉ thay khi giống hơn, giọng đang có không bị ảnh hưởng.',
    )
    if (!start) return
    if (!(await focusSavedVoice(voice))) return
    let extraSourcePath: string | undefined
    if (
      window.confirm(
        `Thêm một file GHI ÂM của đúng giọng ${label}?\n\nĐồng ý = chọn thêm file · Hủy = chỉ dùng audio đã học\n\nFile phải cùng người nói, đúng ngôn ngữ, và không phải audio do app tạo ra.`,
      )
    ) {
      const picked = await window.asf!.japaneseVoice.pickSample()
      if (picked.ok) extraSourcePath = picked.data.filePath
      else if (!picked.error.message.includes('hủy')) return showError(picked.error.message)
    }
    setBusy(true)
    setBusyKind('learn')
    setError(null)
    learningRef.current = true
    setLearnProgress({
      stage: 'train',
      current: 0,
      total: 100,
      percent: 1,
      detail: `Chuẩn bị huấn luyện sâu «${voice.name}»…`,
      elapsedSec: 0,
    })
    const result = await window.asf!.japaneseVoice.trainVoice({ voiceId: voice.id, extraSourcePath })
    learningRef.current = false
    setBusy(false)
    setBusyKind(null)
    if (!result.ok) return showError(result.error.message)
    const data = result.data
    setStatus(data.status)
    const pct = (value: number) => formatVoiceLearnScore(value)
    setLearnProgress({
      stage: 'done',
      current: 100,
      total: 100,
      percent: 100,
      detail: data.improved ? 'Đã lưu model huấn luyện riêng.' : 'Giữ bản hiện tại.',
      matchScore: data.score,
    })
    setNote(
      data.improved
        ? `Vòng ${data.round} xong · học ${data.clips} câu (${(data.speechSec / 60).toFixed(1)} phút). So với câu thật chưa học: model riêng khớp ${pct(data.score)}, ngữ điệu ${pct(data.intonation)}; clone thường ${pct(data.baselineScore)}, ngữ điệu ${pct(data.baselineIntonation)}. Tạo audio sẽ tự dùng model này.`
        : `Vòng ${data.round}: bản mới khớp ${pct(data.score)} (ngữ điệu ${pct(data.intonation)}) chưa tốt hơn ${
            data.previousScore != null ? `bản huấn luyện trước ${pct(data.previousScore)}` : `clone thường ${pct(data.baselineScore)}`
          } — giữ nguyên. Bấm «Học lại sâu» để thử cấu hình khác hoặc thêm audio của cùng người nói.`,
    )
  }

  const masterReady = status?.master.status === 'ready'
  const canClone = Boolean(samplePath && transcript.trim() && voiceName.trim() && !busy)
  const canLearn = Boolean(samplePath && voiceName.trim() && !busy)
  const voices = status?.voices ?? []
  const selectedId = status?.selectedVoiceId ?? ''
  const selectedVoice = voices.find((voice) => voice.id === selectedId) ?? null
  // Narration language comes from the saved voice, not from the "new voice" language picker.
  const selectedLanguage: JapanesePromptLang = selectedVoice?.language ?? voiceLanguage
  const shownVoices = voices.filter(
    (voice) => libraryFilter === 'all' || voice.language === libraryFilter || voice.id === selectedId,
  )
  const currentMatch =
    learnReport?.matchScore ??
    (typeof selectedVoice?.learnMatchScore === 'number' ? selectedVoice.learnMatchScore : null)
  const alreadyVerified = Boolean(learnReport?.verified || selectedVoice?.learnVerified)
  // Any saved voice can be improved: the button opens the file picker when no file is chosen yet.
  const canContinueLearn = Boolean(!busy && continueTarget())

  const learnChips: string[] = []
  if (learnProgress) {
    if (typeof learnProgress.matchScore === 'number') {
      learnChips.push(`khớp ${formatVoiceLearnScore(learnProgress.matchScore)}`)
    }
    if (typeof learnProgress.bestOverall === 'number') {
      learnChips.push(`nguyên tắc ${formatVoiceLearnScore(learnProgress.bestOverall)}`)
    }
    if (typeof learnProgress.round === 'number' && typeof learnProgress.maxRounds === 'number') {
      learnChips.push(`vòng ${learnProgress.round}/${learnProgress.maxRounds}`)
    }
    if (typeof learnProgress.pass === 'number' && typeof learnProgress.maxPasses === 'number') {
      learnChips.push(`lượt ${learnProgress.pass}/${learnProgress.maxPasses}`)
    }
    if (typeof learnProgress.elapsedSec === 'number') {
      learnChips.push(`đã chạy ${formatLearnEta(learnProgress.elapsedSec)}`)
    }
    if (typeof learnProgress.etaSec === 'number' && learnProgress.stage !== 'done') {
      learnChips.push(`còn ${formatLearnEta(learnProgress.etaSec)}`)
    }
  }
  const generateStep = generateStepIndex(progress, Boolean(script.trim()), Boolean(lastJob))
  const generateSummary =
    generateStep >= 6
      ? 'Hoàn tất'
      : `Bước ${Math.max(1, generateStep)}/${GENERATE_STEPS.length}: ${GENERATE_STEPS[Math.max(0, generateStep - 1)]}${
          progress?.stage === 'gpu' && progress.total > 0 ? ` (${progress.current}/${progress.total})` : ''
        }`
  const engineLabel = status?.running ? 'đang chạy' : engineStarting || status?.starting ? 'đang khởi động' : 'chưa chạy'
  const engineTone = status?.running ? 'ok' : engineStarting || status?.starting ? 'run' : 'bad'
  const filteredVoices = voices.filter((voice) => libraryFilter === 'all' || voice.language === libraryFilter)

  return (
    <div className="stack vt">
      <ol className="vt-steps">
        <li>
          <strong>Học giọng</strong>
          <span>Chọn ngôn ngữ, đặt tên, thêm audio gốc. Máy tự nghe và lưu.</span>
        </li>
        <li>
          <strong>Huấn luyện sâu</strong>
          <span>Học lại cả bài nói của người đó: ngữ điệu, nhịp, chỗ ngắt câu.</span>
        </li>
        <li>
          <strong>Tạo audio</strong>
          <span>Chọn giọng, dán kịch bản, chỉnh giọng đọc rồi tạo file.</span>
        </li>
      </ol>
      {error ? (
        <div className="banner" ref={alertRef} role="alert">
          {error}
        </div>
      ) : null}
      {note ? (
        <div className="banner ok" role="status">
          {note}
        </div>
      ) : null}

      <section className="panel stack">
        <div className="vt-head">
          <strong>1 · Học giọng mới</strong>
          <span className="vt-chips">
            <span className={`tag ${engineTone}`} title={status?.url ?? 'http://127.0.0.1:9880'}>
              Bộ máy giọng {engineLabel}
            </span>
            {status?.model ? <span className="tag">{status.model.split(' + ')[0]}</span> : null}
            {status?.running ? null : (
              <button
                type="button"
                className="btn"
                disabled={busy || engineStarting || Boolean(status?.starting)}
                onClick={() => void startEngine()}
              >
                {engineStarting || status?.starting ? 'Đang khởi động…' : 'Khởi động bộ máy'}
              </button>
            )}
            <button type="button" className="btn" disabled={busy} onClick={() => void refresh()}>
              Làm mới
            </button>
          </span>
        </div>

        <div className="vt-form">
          <label className="field">
            Ngôn ngữ của giọng
            <select
              value={voiceLanguage}
              disabled={busy}
              onChange={(event) => setVoiceLanguage(normalizePromptLang(event.target.value))}
            >
              {VOICE_LANGUAGES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Tên giọng (để chọn lại sau này)
            <input
              value={voiceName}
              disabled={busy}
              maxLength={60}
              onChange={(event) => setVoiceName(event.target.value)}
              placeholder="VD: Kano narrate"
            />
          </label>
          <button
            type="button"
            className="btn"
            disabled={busy}
            title="Xóa tên + file đang chọn để học một giọng mới"
            onClick={() => {
              setVoiceName('')
              setSamplePath(null)
              setSampleName(null)
              setSampleSize(null)
              setTranscript('')
              setLearnReport(null)
              setLearnProgress(null)
              setNote('Nhập tên + chọn ngôn ngữ cho giọng mới, rồi thêm audio.')
            }}
          >
            ＋ Giọng mới
          </button>
        </div>
        <p className="muted vt-hint">
          Ngôn ngữ cố định sau khi lưu. Hỗ trợ Nhật · Anh · Trung · Hàn · Quảng Đông (chưa có tiếng Việt).
        </p>

        <label className="row vt-check">
          <input
            type="checkbox"
            checked={autoLearnOnPick}
            disabled={busy}
            onChange={(event) => toggleAutoLearnOnPick(event.target.checked)}
          />
          Tự học ngay khi chọn audio
        </label>
        <div className="row">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void pickSample()}>
            {busyKind === 'asr'
              ? 'Đang nhận transcript…'
              : busyKind === 'learn'
                ? `AI đang học… ${learnProgress?.percent ?? 0}%`
                : 'Thêm audio MP3/WAV'}
          </button>
          <button type="button" className="btn" disabled={!canLearn} onClick={() => void learnVoice()}>
            Học giọng này
          </button>
          <button
            type="button"
            className="btn"
            disabled={!canContinueLearn}
            onClick={() => void continueLearnVoice()}
            title="Tiếp tục học trên giọng đang chọn / file hiện tại đến khi khớp ≥95%"
          >
            {continueTarget()
              ? `Học tiếp #${continueTarget()!.number} «${continueTarget()!.name}» (${voiceLanguageInfo(continueTarget()!.language).shortLabel})`
              : 'Học tiếp ≥95%'}
          </button>
        </div>
        {sampleName ? (
          <p className="vt-file" title={sampleName}>
            File: <strong>{sampleName}</strong>
            {sampleSize != null ? ` · ${formatBytes(sampleSize)}` : ''}
            {transcript.trim() ? ' · đã có transcript nền' : ''}
          </p>
        ) : (
          <p className="muted vt-hint">Chưa chọn file. Điền ngôn ngữ + tên rồi thêm audio.</p>
        )}

        {learnProgress ? (
          <div className="stack" style={{ gap: 6 }}>
            <div
              className={`vt-bar${learnProgress.stage === 'done' ? ' done' : ''}`}
              role="progressbar"
              aria-valuenow={learnProgress.percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div style={{ width: `${Math.max(0, Math.min(100, learnProgress.percent))}%` }} />
            </div>
            <p style={{ margin: 0 }}>
              <strong>{learnProgress.percent}%</strong> · {learnProgress.detail}
            </p>
            {learnChips.length ? (
              <div className="vt-chips">
                {learnChips.map((chip) => (
                  <span key={chip} className="tag">
                    {chip}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {masterReady ? (
          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={() => void playReference()}>
              Nghe mẫu gốc
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void runPreview(false)}>
              Nghe thử clone
            </button>
          </div>
        ) : null}
        {preview ? <audio ref={audioRef} controls autoPlay src={preview} style={{ width: '100%' }} /> : null}

        <details open={Boolean(learnReport) || busyKind === 'learn'}>
          <summary>Nguyên tắc + đối chiếu tự động</summary>
          <ul className="muted vt-list-plain">
            {VOICE_LEARN_PRINCIPLES.map((principle) => {
              const scored = learnReport?.principles.find((item) => item.id === principle.id)
              return (
                <li key={principle.id}>
                  <strong>{principle.title}</strong>
                  {scored ? ` · ${formatVoiceLearnScore(scored.score)}` : ''} — {principle.detail}
                </li>
              )
            })}
          </ul>
          {learnReport?.checks?.length ? (
            <ul className="vt-list-plain">
              {learnReport.checks.map((check) => (
                <li
                  key={check.id}
                  style={{
                    color:
                      check.status === 'pass' ? 'var(--ok)' : check.status === 'warn' ? 'var(--warn)' : 'var(--danger)',
                  }}
                >
                  {check.status === 'pass' ? '✓' : check.status === 'warn' ? '!' : '✗'} {check.label}
                  {typeof check.score === 'number' ? ` · ${formatVoiceLearnScore(check.score)}` : ''} — {check.detail}
                </li>
              ))}
            </ul>
          ) : null}
          {learnReport ? (
            <p className="muted">
              Quét {learnReport.scanned} cửa sổ / {Math.round(learnReport.durationSec)}s · {learnReport.verifyPasses}{' '}
              lượt đối chiếu · khớp {formatVoiceLearnScore(learnReport.matchScore)} ·{' '}
              {learnReport.verified ? 'đã đạt ngưỡng' : 'chưa đạt ngưỡng'} · mất{' '}
              {formatLearnEta(learnReport.elapsedSec)}.
            </p>
          ) : (
            <p className="muted">
              Chỉ «đạt» khi khớp ≥ 95%. Dưới 95% agent học vòng tiếp (đổi đoạn) đến khi đạt hoặc hết thời gian.
            </p>
          )}
        </details>

        <details>
          <summary>Nâng cao — tự nhập lời thoại rồi clone</summary>
          <div className="stack" style={{ marginTop: 8 }}>
            <p className="muted vt-hint">
              AI Agent không cần mục này. Ngôn ngữ transcript = {voiceLanguageInfo(voiceLanguage).label}.
            </p>
            <label className="field">
              Transcript đúng lời trong ~8 giây đầu
              <textarea
                rows={3}
                value={transcript}
                disabled={busy}
                onChange={(event) => setTranscript(event.target.value)}
                placeholder="Tự điền sau khi chọn file, hoặc bấm «Nhận lại transcript»."
              />
            </label>
            <div className="row">
              <button type="button" className="btn" disabled={busy || !samplePath} onClick={() => void autoTranscript()}>
                {busyKind === 'asr' ? 'Đang nhận…' : 'Nhận lại transcript'}
              </button>
              <button type="button" className="btn" disabled={!canClone} onClick={() => void cloneVoice()}>
                {busyKind === 'clone' ? 'Đang clone…' : 'Clone theo lời đã nhập'}
              </button>
            </div>
          </div>
        </details>
      </section>

      <section className="panel stack">
        <div className="vt-head">
          <strong>2 · Giọng đã lưu ({voices.length})</strong>
          <label className="row" style={{ gap: 6 }}>
            <span className="muted">Lọc</span>
            <select
              value={libraryFilter}
              disabled={voices.length === 0}
              onChange={(event) =>
                setLibraryFilter(event.target.value === 'all' ? 'all' : normalizePromptLang(event.target.value))
              }
            >
              <option value="all">Tất cả ({voices.length})</option>
              {VOICE_LANGUAGES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.shortLabel} · {item.label} ({voices.filter((voice) => voice.language === item.id).length})
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="muted vt-hint">
          «Học tiếp» chọn lại đoạn mẫu cho giống hơn. «Huấn luyện sâu» học cả bài nói trên card đồ họa, khoảng 5–10 phút;
          chỉ thay khi nghe giống hơn bản đang có. Bấm lại để học thêm vòng hoặc thêm file của cùng người nói.
        </p>
        {voices.length === 0 ? (
          <p className="muted vt-hint">Chưa có giọng nào. Học giọng ở mục 1.</p>
        ) : filteredVoices.length === 0 ? (
          <p className="muted vt-hint">Không có giọng nào ở ngôn ngữ này.</p>
        ) : (
          <div className="vt-list">
            {filteredVoices.map((voice) => {
              const isSelected = voice.id === selectedId
              const editing = editingId === voice.id
              return (
                <div key={voice.id} className={`vt-card${isSelected ? ' is-selected' : ''}`}>
                  <div className="vt-card-title">
                    <span className="tag">#{voice.number}</span>
                    {editing ? (
                      <input
                        className="vt-edit"
                        value={editName}
                        autoFocus
                        maxLength={60}
                        disabled={busy}
                        onChange={(event) => setEditName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void saveVoiceName(voice.id)
                          if (event.key === 'Escape') setEditingId(null)
                        }}
                      />
                    ) : (
                      <strong className="vt-name" title={voice.name}>
                        {voice.name}
                      </strong>
                    )}
                    <span className="tag">{voiceLanguageInfo(voice.language).shortLabel}</span>
                    {isSelected ? <span className="tag ok">đang dùng</span> : null}
                  </div>
                  <div className="vt-chips muted">
                    {voice.refDurationSec != null ? <span>{voice.refDurationSec.toFixed(1)}s</span> : null}
                    {typeof voice.learnMatchScore === 'number' ? (
                      <span>
                        khớp {formatVoiceLearnScore(voice.learnMatchScore)}
                        {voice.learnVerified ? ' ✓' : ''}
                      </span>
                    ) : null}
                    {voice.finetune ? (
                      <span
                        className="tag ok"
                        title={`Model riêng: ${voice.finetune.clips} câu, ${voice.finetune.sovitsEpochs}/${voice.finetune.gptEpochs} epoch, vòng ${voice.finetune.rounds}. Ngữ điệu ${formatVoiceLearnScore(voice.finetune.intonation)} (clone thường ${formatVoiceLearnScore(voice.finetune.baselineIntonation)}).`}
                      >
                        đã huấn luyện · {(voice.finetune.speechSec / 60).toFixed(0)} phút
                      </span>
                    ) : null}
                    {voice.sourceFileName ? (
                      <span className="vt-file" title={voice.sourceFileName}>
                        {voice.sourceFileName}
                      </span>
                    ) : null}
                  </div>
                  <div className="row">
                    {editing ? (
                      <>
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={busy}
                          onClick={() => void saveVoiceName(voice.id)}
                        >
                          Lưu tên
                        </button>
                        <button type="button" className="btn" disabled={busy} onClick={() => setEditingId(null)}>
                          Hủy
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn"
                          disabled={busy || isSelected}
                          onClick={() => void selectVoice(voice.id)}
                        >
                          {isSelected ? 'Đang dùng' : 'Dùng'}
                        </button>
                        <button type="button" className="btn" disabled={busy} onClick={() => void playVoiceReference(voice.id)}>
                          Nghe mẫu
                        </button>
                        <button type="button" className="btn" disabled={busy} onClick={() => startEditName(voice)}>
                          Sửa tên
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          title={`Học tiếp đúng giọng #${voice.number} «${voice.name}» (${voiceLanguageInfo(voice.language).label}). Không dùng audio của giọng khác.`}
                          onClick={() => void relearnVoice(voice)}
                        >
                          Học tiếp
                        </button>
                        <button
                          type="button"
                          className={voice.finetune ? 'btn' : 'btn-primary'}
                          disabled={busy}
                          title="Học cả bài nói của người này: ngữ điệu, nhịp, chỗ ngắt câu. Chỉ lưu khi giống hơn bản đang dùng."
                          onClick={() => void trainVoice(voice)}
                        >
                          {voice.finetune ? 'Học lại sâu' : 'Huấn luyện sâu'}
                        </button>
                        <button
                          type="button"
                          className="btn-danger"
                          disabled={busy}
                          onClick={() => void deleteVoiceById(voice.id)}
                        >
                          Xóa
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      <section className="panel stack">
        <div className="vt-head">
          <strong>3 · Tạo audio từ kịch bản</strong>
          {selectedVoice ? (
            <span className="tag">
              {formatVoiceLabelWithLanguage(selectedVoice)}
            </span>
          ) : null}
        </div>
        <details>
          <summary>{generateSummary}</summary>
          <ol className="muted vt-list-plain">
            {GENERATE_STEPS.map((label, index) => {
              const done = generateStep > index + 1
              const active = generateStep === index + 1
              return (
                <li key={label} style={{ fontWeight: active ? 700 : 400, opacity: done || active ? 1 : 0.7 }}>
                  {label}
                  {active && progress?.stage === 'gpu' && progress.total > 0
                    ? ` (${progress.current}/${progress.total})`
                    : done
                      ? ' ✓'
                      : ''}
                </li>
              )
            })}
          </ol>
        </details>
        <div className="tts-layout">
          <div className="tts-main">
            <textarea
              rows={16}
              value={script}
              disabled={busy || voices.length === 0}
              onChange={(event) => {
                setScript(event.target.value)
                setLastJob(null)
                setProgress(null)
              }}
              placeholder={`Nhập TXT hoặc dán kịch bản ${voiceLanguageInfo(selectedLanguage).label}. Đọc liền mạch: không cắt giữa câu, không trùng đoạn, ghép một file.`}
            />
            <p className="muted vt-hint">{Array.from(script).length.toLocaleString()} ký tự</p>
          </div>

          <aside className="tts-panel" aria-label="Cài đặt đọc">
            <div className="tts-panel-head">
              <strong>Cài đặt đọc</strong>
              <button type="button" className="btn btn-small" disabled={busy} onClick={resetTtsSettings}>
                Về mặc định
              </button>
            </div>

            <label className="field">
              Giọng đã học {libraryFilter !== 'all' ? `(lọc ${voiceLanguageInfo(libraryFilter).shortLabel})` : ''}
              <select
                value={selectedId}
                disabled={busy || voices.length === 0}
                onChange={(event) => void selectVoice(event.target.value)}
              >
                {voices.length === 0 ? (
                  <option value="">Chưa có giọng — học giọng ở mục 1 trước</option>
                ) : (
                  shownVoices.map((voice) => (
                    <option key={voice.id} value={voice.id}>
                      {formatVoiceLabelWithLanguage(voice)}
                      {voice.finetune ? ' · đã huấn luyện' : ''}
                    </option>
                  ))
                )}
              </select>
              <span className="tts-help">Giọng sẽ đọc kịch bản. Đổi giọng ở đây cũng đổi giọng đang dùng.</span>
            </label>

            {selectedVoice && !selectedVoice.finetune ? (
              <div className="tts-callout">
                <p>Giọng này chưa huấn luyện sâu. Clone thường chỉ nghe vài giây mẫu nên dễ đọc ngang, ít ngắt câu.</p>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => void trainVoice(selectedVoice)}
                >
                  Huấn luyện sâu giọng này
                </button>
              </div>
            ) : null}

            <label className="field">
              Bộ máy đọc
              <select
                value={ttsSettings.model}
                disabled={busy || !masterReady}
                onChange={(event) => updateTtsSettings({ model: event.target.value as JapaneseVoiceModel })}
              >
                <option value="v2proplus">Ổn định (v2ProPlus)</option>
                <option value="v4">Bám ngữ điệu hơn (v4)</option>
              </select>
              <span className="tts-help">
                Ổn định: bản đã kiểm tra, dùng được giọng đã huấn luyện sâu. Bám ngữ điệu: lên xuống rõ hơn, chỉ dùng
                clone thường.
              </span>
            </label>
            {selectedVoice?.finetune ? (
              <label className="vt-check">
                <input
                  type="checkbox"
                  checked={ttsSettings.useTrained && ttsSettings.model === 'v2proplus'}
                  disabled={busy || ttsSettings.model !== 'v2proplus'}
                  onChange={(event) => updateTtsSettings({ useTrained: event.target.checked })}
                />
                Dùng giọng đã huấn luyện sâu
                <span className="tts-help">
                  Bật: đọc bằng bản đã học cả bài nói. Tắt: đọc bằng clone thường. Chỉ có với bộ máy «Ổn định».
                </span>
              </label>
            ) : null}

            <TtsSlider
              label="Độ ổn định"
              hint="Nghiêng về Sáng tạo: nhấn nhá thay đổi nhiều hơn giữa các lần đọc. Nghiêng về Ổn định: đọc đều, ít bất ngờ. Giữa là mức đã chỉnh cho giọng."
              left="Sáng tạo"
              right="Ổn định"
              value={ttsSettings.stability}
              disabled={busy || !masterReady}
              onChange={(value) => updateTtsSettings({ stability: value })}
            />
            <TtsSlider
              label="Độ giống mẫu"
              hint="Cao: dùng mọi đoạn ghi âm đã học, gần giọng gốc nhất. Thấp: chỉ đoạn mẫu chính, đọc tự do hơn."
              left="Thấp"
              right="Cao"
              value={ttsSettings.similarity}
              disabled={busy || !masterReady}
              onChange={(value) => updateTtsSettings({ similarity: value })}
            />

            <div className="field">
              Cách đọc
              <div className="tts-segment" role="radiogroup" aria-label="Cách đọc">
                {(['original', 'anime'] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={mode === value}
                    className={mode === value ? 'active' : ''}
                    disabled={busy || !masterReady}
                    onClick={() => setMode(value)}
                  >
                    {value === 'original' ? 'Như mẫu gốc' : 'Anime'}
                  </button>
                ))}
              </div>
              <span className="tts-help">Như mẫu gốc: giữ cách nói của audio đã học. Anime: nhấn mạnh và sinh động hơn.</span>
            </div>

            <label className="field">
              Màu giọng
              <select
                value={ttsSettings.voiceColor}
                disabled={busy || !masterReady}
                onChange={(event) => updateTtsSettings({ voiceColor: event.target.value as VoiceColorId })}
              >
                {VOICE_COLORS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
              <span className="tts-help">Đổi độ trầm, độ ấm sau khi đọc. Người nói vẫn là giọng đã học.</span>
            </label>

            <div className="field">
              Ngôn ngữ đọc
              <span className="tts-readonly">{selectedVoice ? voiceLanguageInfo(selectedVoice.language).label : '—'}</span>
              <span className="tts-help">Cố định theo giọng đã lưu. Muốn ngôn ngữ khác thì chọn giọng khác.</span>
            </div>

            <details className="tts-effects" open={activeEffectCount > 0}>
              <summary>Hiệu ứng âm thanh{activeEffectCount > 0 ? ` · ${activeEffectCount} đang bật` : ''}</summary>
              <p className="tts-help">Chỉ đổi cảm giác thu âm. Không đổi người nói.</p>
              <label className="field">
                Bộ lọc
                <select
                  value={ttsSettings.effects.filter}
                  disabled={busy || !masterReady}
                  onChange={(event) => updateTtsEffects({ filter: event.target.value as VoiceFilterId })}
                >
                  {VOICE_FILTERS.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <span className="tts-help">Điện thoại, radio, hoặc tiếng như vọng qua tường.</span>
              </label>
              <TtsSlider
                label="Tiếng nền"
                hint="Thêm tiếng rè nhẹ như phòng thu thật. Kéo hết sang trái để tắt."
                left="Tắt"
                right="Nhiều"
                value={ttsSettings.effects.noise}
                disabled={busy || !masterReady}
                onChange={(value) => updateTtsEffects({ noise: value })}
              />
              <TtsSlider
                label="Độ vang phòng"
                hint="Khô: như thu sát. Vang: như nói trong phòng rộng."
                left="Khô"
                right="Vang"
                value={ttsSettings.effects.space}
                disabled={busy || !masterReady}
                onChange={(value) => updateTtsEffects({ space: value })}
              />
              <TtsSlider
                label="Khoảng cách micro"
                hint="Gần micro: rõ, to. Xa: nhỏ hơn, mờ hơn, vang hơn."
                left="Gần"
                right="Xa"
                value={ttsSettings.effects.distance}
                disabled={busy || !masterReady}
                onChange={(value) => updateTtsEffects({ distance: value })}
              />
            </details>

            <div className="tts-row2">
              <label className="field">
                Tốc độ
                <input
                  type="number"
                  min={0.5}
                  max={2}
                  step={0.05}
                  value={speed}
                  disabled={busy || !masterReady}
                  onChange={(event) => setSpeed(event.target.value)}
                />
                <span className="tts-help">1 là tốc độ gốc. Nhỏ hơn thì chậm, lớn hơn thì nhanh.</span>
              </label>
              <label className="field">
                Định dạng file
                <select
                  value={format}
                  disabled={busy || !masterReady}
                  onChange={(event) => setFormat(event.target.value as 'mp3' | 'wav')}
                >
                  <option value="mp3">MP3 — nhẹ, dễ gửi</option>
                  <option value="wav">WAV — giữ chất lượng gốc</option>
                </select>
              </label>
            </div>
          </aside>
        </div>        <div className="row">
          <button type="button" className="btn" disabled={busy || voices.length === 0} onClick={() => void importTxt()}>
            Nhập file TXT
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !masterReady || !script.trim()}
            onClick={() => void runPreview(true)}
          >
            {busy && busyKind === 'preview' ? 'Đang tạo…' : 'Nghe thử kịch bản'}
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || !masterReady || !selectedId || !script.trim()}
            onClick={() => void generate()}
          >
            {busy && progress?.stage === 'gpu' && progress.total > 0
              ? `Đang đọc ${progress.current}/${progress.total}`
              : busy && !lastJob
                ? 'Đang tạo…'
                : 'Tạo audio'}
          </button>
          <button type="button" className="btn" disabled={busy || !lastJob} onClick={() => void download()}>
            Tải audio xuống
          </button>
        </div>
        {lastJob ? (
          <p className="muted vt-file" title={lastJob.filePath}>
            {lastJob.fileName}
            {lastJob.voiceNumber != null ? ` · giọng #${lastJob.voiceNumber}` : ''} · {lastJob.chunkCount} đoạn ·{' '}
            {Math.round(lastJob.durationMs / 1000)}s
          </p>
        ) : null}
      </section>
    </div>
  )
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function TtsSlider(props: {
  label: string
  hint: string
  left: string
  right: string
  value: number
  disabled?: boolean
  onChange: (value: number) => void
}) {
  const percent = Math.round(props.value * 100)
  return (
    <div className="tts-slider" title={props.hint}>
      <div className="tts-slider-head">
        <span>{props.label}</span>
        <span className="muted">{percent}</span>
      </div>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={percent}
        aria-label={props.label}
        disabled={props.disabled}
        onChange={(event) => props.onChange(Number(event.target.value) / 100)}
      />
      <div className="tts-slider-ends muted">
        <span>{props.left}</span>
        <span>{props.right}</span>
      </div>
      <p className="tts-help">{props.hint}</p>
    </div>
  )
}