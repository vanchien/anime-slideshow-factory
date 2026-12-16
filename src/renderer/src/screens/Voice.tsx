import { useEffect, useState } from 'react'
import type { ProjectRecord, SubtitleCue, VoiceDesk, VoiceSpeaker } from '../../../shared/types'

export function VoiceScreen() {
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [projectId, setProjectId] = useState('')
  const [desk, setDesk] = useState<VoiceDesk | null>(null)
  const [speakers, setSpeakers] = useState<VoiceSpeaker[]>([])
  const [speakerName, setSpeakerName] = useState('')
  const [styleId, setStyleId] = useState('')
  const [version, setVersion] = useState<string | null>(null)
  const [fontInstalled, setFontInstalled] = useState<boolean | null>(null)
  const [surface, setSurface] = useState('')
  const [pronunciation, setPronunciation] = useState('')
  const [sceneId, setSceneId] = useState('')
  const [japanese, setJapanese] = useState('')
  const [cues, setCues] = useState<SubtitleCue[]>([])
  const [previewMs, setPreviewMs] = useState(0)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [subtitleText, setSubtitleText] = useState('')
  const [confirmReplace, setConfirmReplace] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async (id = projectId) => {
    if (!id) return
    const result = await window.asf!.voice.get(id)
    if (!result.ok) return setError(result.error.message)
    setDesk(result.data)
    setFontInstalled(result.data.fontInstalled)
    setSceneId((current) => current || result.data.scenes[0]?.sceneId || '')
  }

  useEffect(() => {
    void (async () => {
      const checked = await window.asf!.voice.check()
      if (!checked.ok) {
        setVersion(null)
        setError('Chưa có giọng đọc nào. VOICEVOX chưa chạy trên máy này.')
        return
      }
      setVersion(checked.data.version)
      setFontInstalled(checked.data.fontInstalled)
      const listed = await window.asf!.voice.speakers()
      if (!listed.ok) {
        setSpeakers([])
        setError(listed.error.message)
        return
      }
      setError(null)
      setSpeakers(listed.data)
      setSpeakerName(listed.data[0]?.name ?? '')
      setStyleId(String(listed.data[0]?.styles[0]?.id ?? ''))
      setNotice(listed.data.length === 0 ? 'VOICEVOX không trả giọng nào.' : `${listed.data.length} giọng đọc.`)
    })()
  }, [])

  useEffect(() => {
    void window.asf!.projects.list().then((result) => {
      if (!result.ok) return setError(result.error.message)
      setProjects(result.data)
      const first = result.data[0]?.id ?? ''
      setProjectId(first)
      void load(first)
    })
  }, [])

  useEffect(() => {
    const pending = desk?.scenes.some((scene) => scene.take?.status === 'queued' || scene.take?.status === 'running')
    if (!pending) return
    const timer = setInterval(() => void load(), 1200)
    return () => clearInterval(timer)
  }, [desk, projectId])

  const scene = desk?.scenes.find((item) => item.sceneId === sceneId) ?? null
  const savedJapanese = scene?.japanese ?? ''
  const cueKey = scene?.cues.map((cue) => `${cue.startMs}:${cue.endMs}:${cue.text}`).join('|') ?? ''
  const takeStatus = scene?.take?.status ?? ''
  const wavReady = Boolean(scene?.take?.wavReady)
  const durationMs = scene?.take?.durationMs ?? 0

  useEffect(() => {
    setJapanese(savedJapanese)
    setCues(scene?.cues ?? [])
    setPreviewMs(0)
    setSubtitleText('')
    setConfirmReplace(false)
  }, [sceneId, savedJapanese, cueKey, takeStatus])

  useEffect(() => {
    if (!wavReady || !sceneId) {
      setAudioUrl(null)
      return
    }
    let cancelled = false
    let url = ''
    void window.asf!.voice.audio(sceneId).then((result) => {
      if (cancelled || !result.ok) return
      const binary = atob(result.data.base64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
      url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
      setAudioUrl(url)
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [sceneId, wavReady, durationMs])

  const check = async () => {
    const result = await window.asf!.voice.check()
    if (!result.ok) {
      setVersion(null)
      return setError(result.error.message)
    }
    setError(null)
    setVersion(result.data.version)
    setFontInstalled(result.data.fontInstalled)
    setNotice(`VOICEVOX ${result.data.version}.`)
  }

  const loadSpeakers = async () => {
    const result = await window.asf!.voice.speakers()
    if (!result.ok) {
      setSpeakers([])
      return setError(result.error.message)
    }
    setError(null)
    setSpeakers(result.data)
    setSpeakerName(result.data[0]?.name ?? '')
    setStyleId(String(result.data[0]?.styles[0]?.id ?? ''))
    setNotice(result.data.length === 0 ? 'VOICEVOX không trả speaker nào.' : `Có ${result.data.length} speaker.`)
  }

  const saveCast = async () => {
    const speaker = speakers.find((item) => item.name === speakerName)
    const style = speaker?.styles.find((item) => String(item.id) === styleId)
    if (!speaker || !style) return setError('Hãy chọn speaker và style từ danh sách VOICEVOX.')
    const result = await window.asf!.voice.saveCast({
      projectId,
      styleId: style.id,
      speakerName: speaker.name,
      styleName: style.name,
    })
    if (!result.ok) return setError(result.error.message)
    setError(null)
    setNotice(`Đã chọn ${result.data.speakerName} · ${result.data.styleName}.`)
    await load()
  }

  const saveTerm = async () => {
    const result = await window.asf!.voice.savePronunciation({ projectId, surface, pronunciation })
    if (!result.ok) return setError(result.error.message)
    setSurface('')
    setPronunciation('')
    setNotice('Đã lưu cách đọc. Từ điển chỉ đổi phần gửi sang VOICEVOX, không đổi chữ trên phụ đề.')
    await load()
  }

  const saveJapanese = async () => {
    const result = await window.asf!.voice.saveJapanese({ sceneId, japanese })
    if (!result.ok) return setError(result.error.message)
    setError(null)
    setNotice(
      result.data.missingTerms.length > 0
        ? `Đã lưu narration. Còn thiếu trong câu: ${result.data.missingTerms.join(', ')}.`
        : 'Đã lưu narration tiếng Nhật. Không có bản dịch tự động.',
    )
    await load()
  }

  const enqueue = async () => {
    const result = await window.asf!.voice.enqueue({ sceneId, confirm: confirmReplace })
    if (!result.ok) return setError(result.error.message)
    setError(null)
    setNotice(result.data.deduped ? 'Cảnh này đã có job giọng đang chạy.' : 'Đã xếp job tạo WAV cho riêng cảnh này.')
    await load()
  }

  const retryFailed = async () => {
    const result = await window.asf!.voice.retryFailed(projectId)
    if (!result.ok) return setError(result.error.message)
    setNotice(
      result.data.jobIds.length === 0
        ? 'Không có audio lỗi để tạo lại.'
        : `Đã xếp tạo lại ${result.data.jobIds.length} audio lỗi.`,
    )
    await load()
  }

  const saveTiming = async () => {
    const result = await window.asf!.voice.saveCues({ sceneId, cues })
    if (!result.ok) return setError(result.error.message)
    setNotice('Đã lưu timing chỉnh tay. File WAV không đổi.')
    await load()
  }

  const showSubtitles = async () => {
    const result = await window.asf!.voice.subtitles(sceneId)
    if (!result.ok) return setError(result.error.message)
    setSubtitleText(`${result.data.srt}\n\n${result.data.ass}`)
  }

  if (projects.length === 0) return <p className="muted">Tạo một project trước khi làm giọng và phụ đề.</p>

  const speaker = speakers.find((item) => item.name === speakerName)
  const activeCue =
    cues.find((cue) => previewMs >= cue.startMs && previewMs < cue.endMs) ??
    (previewMs === 0 ? cues[0] : undefined)
  const previewCaption = activeCue?.text ?? (scene?.japanese ? scene.japanese : '')
  const previewIsTiming = Boolean(activeCue)

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          Một giọng đọc cho lời thoại tiếng Nhật. Danh sách chỉ hiện giọng VOICEVOX đang chạy trên máy, không có giọng mẫu sẵn.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}
      <label className="field">
        <span>Dự án</span>
        <select value={projectId} onChange={(event) => { setProjectId(event.target.value); setSceneId(''); void load(event.target.value) }}>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      <section className="panel stack">
        <strong>VOICEVOX</strong>
        <p className="muted">
          {version ? `Phiên bản ${version}.` : 'Chưa kiểm tra trong phiên này.'}{' '}
          {fontInstalled === null
            ? ''
            : fontInstalled
              ? 'Đã thấy file Noto Sans CJK JP.'
              : 'Chưa thấy file Noto Sans CJK JP trong thư mục Fonts. File ASS vẫn ghi đúng tên font này.'}
        </p>
        <div className="row">
          <button type="button" className="btn-primary" onClick={() => void check()}>Kiểm tra VOICEVOX</button>
          <button type="button" className="btn" onClick={() => void loadSpeakers()}>Lấy danh sách giọng</button>
        </div>
        <div className="grid-2">
          <label className="field">
            <span>Giọng</span>
            <select value={speakerName} onChange={(event) => {
              const next = speakers.find((item) => item.name === event.target.value)
              setSpeakerName(event.target.value)
              setStyleId(String(next?.styles[0]?.id ?? ''))
            }}>
              {speakers.length === 0 ? <option value="">Chưa có giọng</option> : null}
              {speakers.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Kiểu đọc</span>
            <select value={styleId} onChange={(event) => setStyleId(event.target.value)}>
              {(speaker?.styles ?? []).map((style) => <option key={style.id} value={style.id}>{style.name}</option>)}
            </select>
          </label>
        </div>
        <p className="muted">
          {desk?.cast ? `Đang dùng ${desk.cast.speakerName} · ${desk.cast.styleName} (#${desk.cast.styleId}).` : 'Chưa lưu style cho project này.'}
        </p>
        <button type="button" className="btn" onClick={() => void saveCast()} disabled={speakers.length === 0}>Lưu giọng</button>
      </section>
      {speakers.length === 0 ? (
        <p className="muted">Khi VOICEVOX chạy, danh sách giọng hiện ở đây. Ứng dụng không thêm giọng giả.</p>
      ) : <>
      <section className="panel stack">
        <strong>Cách đọc riêng</strong>
        {desk?.dictionary.map((entry) => (
          <div className="row" key={entry.id}>
            <span>{entry.surface} → {entry.pronunciation}</span>
            <button type="button" className="btn" onClick={() => void window.asf!.voice.removePronunciation(entry.id).then(() => load())}>Xóa</button>
          </div>
        ))}
        <div className="grid-2">
          <label className="field">
            <span>Mặt chữ</span>
            <input value={surface} onChange={(event) => setSurface(event.target.value)} />
          </label>
          <label className="field">
            <span>Cách đọc</span>
            <input value={pronunciation} onChange={(event) => setPronunciation(event.target.value)} />
          </label>
        </div>
        <button type="button" className="btn" onClick={() => void saveTerm()}>Thêm cách đọc</button>
      </section>
      <section className="panel stack">
        <strong>Lời thoại tiếng Nhật</strong>
        <div className="row">
          {desk?.scenes.map((item) => (
            <button type="button" className="btn" key={item.sceneId} onClick={() => setSceneId(item.sceneId)}>
              {item.number}. {item.title}
            </button>
          ))}
        </div>
        {scene ? (
          <>
            <p className="muted">Narration gốc, chỉ để đối chiếu: {scene.sourceNarration || 'trống'}</p>
            <label className="field compact">
              <span>Narration tiếng Nhật</span>
              <textarea value={japanese} onChange={(event) => setJapanese(event.target.value)} />
            </label>
            {scene.missingTerms.length > 0 ? <p>Câu này chưa chứa: {scene.missingTerms.join(', ')}</p> : null}
            <div className="row">
              <button type="button" className="btn-primary" onClick={() => void saveJapanese()}>Lưu narration</button>
              <button type="button" className="btn" onClick={() => void enqueue()} disabled={scene.take?.status === 'succeeded' && !confirmReplace}>
                {scene.take?.status === 'failed' ? 'Tạo lại audio lỗi' : 'Tạo audio'}
              </button>
              <button type="button" className="btn" onClick={() => void retryFailed()}>Tạo lại các audio lỗi</button>
            </div>
            {scene.take?.status === 'succeeded' ? (
              <label className="row">
                <input type="checkbox" checked={confirmReplace} onChange={(event) => setConfirmReplace(event.target.checked)} />
                <span>Tôi xác nhận tạo lại riêng audio cảnh này</span>
              </label>
            ) : null}
            <p className="muted">
              {scene.take
                ? `Audio: ${scene.take.status}${scene.take.durationMs ? ` · ${scene.take.durationMs} ms` : ''}${scene.take.timingSource ? ` · timing ${scene.take.timingSource}` : ''}${scene.take.errorMessage ? ` · ${scene.take.errorMessage}` : ''}`
                : 'Chưa tạo audio.'}
            </p>
          </>
        ) : <p className="muted">Chưa có cảnh.</p>}
      </section>
      <section className="panel stack">
        <strong>Nghe và xem phụ đề</strong>
        <div className="stage" aria-label="Subtitle Preview">
          <span className="stage-face">vùng mặt</span>
          <p className="stage-caption">{previewCaption}</p>
        </div>
        <p className="muted">
          {previewIsTiming
            ? 'Dòng đang hiện theo thời điểm audio.'
            : 'Đây là kiểu chữ trắng, viền đen, font Noto Sans CJK JP, đặt dưới khung. Chưa có timing vì chưa có audio khớp.'}
        </p>
        {audioUrl ? (
          <audio
            controls
            src={audioUrl}
            onTimeUpdate={(event) => setPreviewMs(Math.round(event.currentTarget.currentTime * 1000))}
          />
        ) : <p className="muted">Chưa có WAV để nghe.</p>}
        {cues.map((cue, index) => (
          <div className="grid-2" key={`${cue.startMs}-${index}`}>
            <label className="field">
              <span>Bắt đầu ms</span>
              <input value={String(cue.startMs)} onChange={(event) => setCues(cues.map((item, itemIndex) => itemIndex === index ? { ...item, startMs: Number(event.target.value) } : item))} />
            </label>
            <label className="field">
              <span>Kết thúc ms</span>
              <input value={String(cue.endMs)} onChange={(event) => setCues(cues.map((item, itemIndex) => itemIndex === index ? { ...item, endMs: Number(event.target.value) } : item))} />
            </label>
            <label className="field compact">
              <span>Chữ phụ đề</span>
              <textarea value={cue.text} onChange={(event) => setCues(cues.map((item, itemIndex) => itemIndex === index ? { ...item, text: event.target.value } : item))} />
            </label>
          </div>
        ))}
        <div className="row">
          <button type="button" className="btn" onClick={() => void saveTiming()} disabled={cues.length === 0}>Lưu mốc thời gian</button>
          <button type="button" className="btn" onClick={() => void showSubtitles()}>Xem SRT và ASS</button>
        </div>
        {subtitleText ? <textarea readOnly value={subtitleText} /> : null}
      </section>
      </>}
    </div>
  )
}
