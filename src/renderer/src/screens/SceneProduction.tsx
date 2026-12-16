import { useEffect, useState } from 'react'
import type { SceneDesk } from '../../../shared/types'

export function SceneProduction({ sceneId }: { sceneId: string }) {
  const [desk, setDesk] = useState<SceneDesk | null>(null)
  const [prompt, setPrompt] = useState('')
  const [negative, setNegative] = useState('')
  const [japanese, setJapanese] = useState('')
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [previewMs, setPreviewMs] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async (id = sceneId) => {
    if (!id) return
    const result = await window.asf!.scenes.desk(id)
    if (!result.ok) return setError(result.error.message)
    setError(null)
    setDesk(result.data)
  }

  useEffect(() => {
    setDesk(null)
    setNotice(null)
    void load(sceneId)
  }, [sceneId])

  useEffect(() => {
    if (!desk || desk.sceneId !== sceneId) return
    setPrompt(desk.imagePrompt)
    setNegative(desk.negativePrompt)
    setJapanese(desk.japanese)
  }, [sceneId, desk?.imagePrompt, desk?.negativePrompt, desk?.japanese])

  useEffect(() => {
    const image = desk?.assets.find((asset) => asset.role === 'image' && asset.exists)
    if (!image) {
      setImageUrl(null)
      return
    }
    let cancelled = false
    let url = ''
    void window.asf!.scenes.image(sceneId).then((result) => {
      if (cancelled || !result.ok) return
      url = URL.createObjectURL(new Blob([bytesOf(result.data.base64)], { type: 'image/png' }))
      setImageUrl(url)
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [sceneId, desk?.assets.find((asset) => asset.role === 'image')?.updatedAt, desk?.assets.find((asset) => asset.role === 'image')?.exists])

  useEffect(() => {
    const voice = desk?.assets.find((asset) => asset.role === 'voice' && asset.exists)
    if (!voice) {
      setAudioUrl(null)
      return
    }
    let cancelled = false
    let url = ''
    void window.asf!.voice.audio(sceneId).then((result) => {
      if (cancelled || !result.ok) return
      url = URL.createObjectURL(new Blob([bytesOf(result.data.base64)], { type: 'audio/wav' }))
      setAudioUrl(url)
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [sceneId, desk?.assets.find((asset) => asset.role === 'voice')?.updatedAt])

  if (!sceneId) return <p className="muted">Chọn một cảnh trong danh sách.</p>
  if (!desk) return <p className="muted">{error ?? 'Đang đọc thư mục cảnh…'}</p>

  const image = desk.assets.find((asset) => asset.role === 'image')
  const activeCue = desk.cues.find((cue) => previewMs >= cue.startMs && previewMs < cue.endMs) ?? desk.cues[0]
  const pending = desk.jobs.some((job) => job.status === 'queued' || job.status === 'running')

  const savePrompt = async () => {
    const result = await window.asf!.scenes.savePrompt({ sceneId, imagePrompt: prompt, negativePrompt: negative })
    if (!result.ok) return setError(result.error.message)
    setNotice('Đã lưu prompt. Cốt truyện không bị viết lại.')
    await load()
  }

  const saveJapanese = async () => {
    const result = await window.asf!.voice.saveJapanese({ sceneId, japanese })
    if (!result.ok) return setError(result.error.message)
    setNotice('Đã lưu narration tiếng Nhật.')
    await load()
  }

  const regenerateImage = async () => {
    if (!prompt.trim()) return setError('Cảnh chưa có image prompt.')
    const result = await window.asf!.images.enqueue({ sceneId, prompt: prompt.trim().slice(0, 2000) })
    if (!result.ok) return setError(result.error.message)
    setNotice(result.data.deduped ? 'Job ảnh này đã có.' : 'Đã xếp tạo lại ảnh.')
    await load()
  }

  const regenerateVoice = async () => {
    const result = await window.asf!.voice.enqueue({ sceneId, confirm: true })
    if (!result.ok) return setError(result.error.message)
    setNotice('Đã xếp tạo lại giọng cho riêng cảnh này.')
    await load()
  }

  const renderScene = async () => {
    const result = await window.asf!.scenes.render(sceneId)
    if (!result.ok) return setError(result.error.message)
    setNotice(result.data.deduped ? 'Render cảnh này đang chờ.' : 'Đã xếp render cảnh.')
    await load()
  }

  const lock = async (locked: boolean) => {
    const result = await window.asf!.scenes.setImageLock({ sceneId, locked })
    if (!result.ok) return setError(result.error.message)
    setNotice(locked ? 'Đã khóa ảnh đã duyệt.' : 'Đã mở khóa ảnh.')
    await load()
  }

  const readFile = async (file: File) => {
    const data = await file.arrayBuffer()
    let text = ''
    const bytes = new Uint8Array(data)
    for (const byte of bytes) text += String.fromCharCode(byte)
    return btoa(text)
  }

  const onImage = async (file: File | undefined) => {
    if (!file) return
    const result = await window.asf!.scenes.importImage({ sceneId, base64: await readFile(file) })
    if (!result.ok) return setError(result.error.message)
    setNotice(`Đã thay ảnh. Asset ID ${result.data.id} được giữ.`)
    await load()
  }

  const onAudio = async (role: 'music' | 'sfx', file: File | undefined) => {
    if (!file) return
    const result = await window.asf!.scenes.importAudio({ sceneId, role, base64: await readFile(file) })
    if (!result.ok) return setError(result.error.message)
    setNotice(`Đã gắn ${role === 'music' ? 'nhạc nền' : 'hiệu ứng'}. ID ${result.data.id}.`)
    await load()
  }

  return (
    <div className="stack">
      {error ? <div className="banner">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}
      <p className="muted">
        {desk.folder}. Mỗi file gắn bằng asset ID, không chỉ bằng tên file.
        {pending ? ' Có job đang chạy.' : ''}
      </p>
      <section className="panel stack">
        <strong>Image Preview</strong>
        {imageUrl ? <img src={imageUrl} alt="" style={{ maxWidth: '100%', maxHeight: 280 }} /> : <p className="muted">Chưa có image.png.</p>}
        <p className="muted">
          {image ? `ID ${image.id}${image.locked ? ' · đã khóa' : ''}` : 'Chưa có bản ghi ảnh.'}
        </p>
        <div className="row">
          <label className="btn">
            Thay ảnh PNG
            <input type="file" accept="image/png" hidden onChange={(event) => void onImage(event.target.files?.[0])} />
          </label>
          <button type="button" className="btn" onClick={() => void lock(true)} disabled={!image || image.locked}>Khóa ảnh đã duyệt</button>
          <button type="button" className="btn" onClick={() => void lock(false)} disabled={!image?.locked}>Mở khóa</button>
          <button type="button" className="btn" onClick={() => void regenerateImage()} disabled={image?.locked}>Tạo lại ảnh</button>
        </div>
      </section>
      <section className="panel stack">
        <strong>Prompt Editor</strong>
        <label className="field compact">
          <span>Image prompt</span>
          <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} />
        </label>
        <label className="field compact">
          <span>Negative prompt</span>
          <textarea value={negative} onChange={(event) => setNegative(event.target.value)} />
        </label>
        <button type="button" className="btn" onClick={() => void savePrompt()}>Lưu prompt</button>
      </section>
      <section className="panel stack">
        <strong>Character Reference</strong>
        {desk.characters.length === 0 ? <p className="muted">Cảnh chưa chọn nhân vật.</p> : desk.characters.map((character) => (
          <p key={character.id}>{character.name} · {character.hairColor || 'chưa ghi tóc'} · {character.outfit || 'chưa ghi trang phục'} · ID {character.id}</p>
        ))}
      </section>
      <section className="panel stack">
        <strong>Narration Editor</strong>
        <p className="muted">Narration gốc: {desk.sourceNarration || 'trống'}</p>
        <label className="field compact">
          <span>Narration tiếng Nhật</span>
          <textarea value={japanese} onChange={(event) => setJapanese(event.target.value)} />
        </label>
        <div className="row">
          <button type="button" className="btn" onClick={() => void saveJapanese()}>Lưu narration</button>
          <button type="button" className="btn" onClick={() => void regenerateVoice()}>Tạo lại giọng</button>
        </div>
      </section>
      <section className="panel stack">
        <strong>Voice Preview và Subtitle Preview</strong>
        <div className="stage">
          <span className="stage-face">vùng mặt</span>
          <p className="stage-caption">{activeCue?.text || japanese}</p>
        </div>
        {audioUrl ? (
          <audio controls src={audioUrl} onTimeUpdate={(event) => setPreviewMs(Math.round(event.currentTarget.currentTime * 1000))} />
        ) : <p className="muted">Chưa có voice.wav.</p>}
      </section>
      <section className="panel stack">
        <strong>Nhạc nền và hiệu ứng</strong>
        <div className="row">
          <label className="btn">
            Gắn nhạc nền
            <input type="file" accept="audio/wav,audio/mpeg" hidden onChange={(event) => void onAudio('music', event.target.files?.[0])} />
          </label>
          <label className="btn">
            Gắn hiệu ứng
            <input type="file" accept="audio/wav,audio/mpeg" hidden onChange={(event) => void onAudio('sfx', event.target.files?.[0])} />
          </label>
        </div>
      </section>
      <section className="panel stack">
        <strong>Job Status</strong>
        {desk.jobs.length === 0 ? <p className="muted">Chưa có job của cảnh này.</p> : desk.jobs.map((job) => (
          <p key={job.id}>{job.type} · {job.status}{job.errorMessage ? ` · ${job.errorMessage}` : ''}</p>
        ))}
        <button type="button" className="btn-primary" onClick={() => void renderScene()}>Dựng lại cảnh</button>
        {desk.blocking.length > 0 ? (
          <p>Thiếu trước khi render: {desk.blocking.map((item) => item.label).join(', ')}.</p>
        ) : <p>Đủ file bắt buộc để render.</p>}
      </section>
      <section className="panel stack">
        <strong>Asset ID</strong>
        {desk.assets.map((asset) => (
          <p key={asset.id}>{asset.role}: {asset.id} · {asset.fileName} · {asset.exists ? 'có file' : 'thiếu file'}{asset.locked ? ' · khóa' : ''}</p>
        ))}
      </section>
    </div>
  )
}

function bytesOf(base64: string) {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}
