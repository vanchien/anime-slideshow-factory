import { useEffect, useMemo, useState } from 'react'
import type {
  VoiceBootstrapStatus,
  VoiceLibraryDesk,
  VoicePreviewParams,
} from '../../../shared/types'

const DEFAULT_PARAMS: VoicePreviewParams = {
  speedScale: 0.95,
  pitchScale: 0,
  intonationScale: 1,
  volumeScale: 1,
  pauseSec: 0.18,
}

export function NarratorSetupScreen() {
  const [status, setStatus] = useState<VoiceBootstrapStatus | null>(null)
  const [library, setLibrary] = useState<VoiceLibraryDesk | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [params, setParams] = useState<VoicePreviewParams>(DEFAULT_PARAMS)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [stylePick, setStylePick] = useState<Record<string, string>>({})
  const [playing, setPlaying] = useState<string | null>(null)
  const [previewCache, setPreviewCache] = useState<Record<string, string>>({})

  const refresh = async () => {
    const [boot, lib] = await Promise.all([
      window.asf!.voiceBootstrap.status(),
      window.asf!.voiceLibrary.desk(),
    ])
    if (!boot.ok) setError(boot.error.message)
    else {
      setStatus(boot.data)
      if (boot.data.params) setParams(boot.data.params)
    }
    if (!lib.ok) setError(lib.error.message)
    else setLibrary(lib.data)
  }

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      void refresh()
    }, 2000)
    return () => window.clearInterval(timer)
  }, [])

  const installing =
    status &&
    status.stage !== 'idle' &&
    status.stage !== 'ready' &&
    status.stage !== 'error' &&
    status.stage !== 'generating_preview'

  const freeGb = useMemo(() => {
    if (library?.freeBytes == null) return null
    return (library.freeBytes / (1024 * 1024 * 1024)).toFixed(1)
  }, [library?.freeBytes])

  const toggleSelect = (id: string) => {
    setSelectedIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]))
  }

  const installEngine = async (force: boolean) => {
    setBusyKey('engine')
    setNote(null)
    const result = await window.asf!.voiceBootstrap.run({ force })
    setBusyKey(null)
    if (!result.ok) setError(result.error.message)
    else {
      setError(null)
      setStatus(result.data)
      setNote(result.data.detail)
    }
    await refresh()
  }

  const download = async (ids: string[]) => {
    setBusyKey('download')
    setNote(null)
    const result = await window.asf!.voiceLibrary.download({ ids })
    setBusyKey(null)
    if (!result.ok) setError(result.error.message)
    else {
      setError(null)
      setLibrary(result.data)
      setNote(`Đã xử lý tải ${ids.length} gói. Engine đã đồng bộ lại /speakers.`)
      setSelectedIds([])
    }
    await refresh()
  }

  const cancel = async (id: string) => {
    const result = await window.asf!.voiceLibrary.cancel({ id })
    if (result.ok) setLibrary(result.data)
  }

  const remove = async (id: string) => {
    setBusyKey(`remove-${id}`)
    const result = await window.asf!.voiceLibrary.remove({ id })
    setBusyKey(null)
    if (!result.ok) setError(result.error.message)
    else {
      setError(null)
      setLibrary(result.data)
      setNote('Đã gỡ gói. Các gói khác giữ nguyên.')
    }
    await refresh()
  }

  const previewSpeaker = async (speakerName: string, styleName: string) => {
    const cacheKey = `${speakerName}::${styleName}`
    setBusyKey(cacheKey)
    setNote(null)
    const result = await window.asf!.voiceBootstrap.generatePreview({
      speakerName,
      styleName,
      params,
    })
    setBusyKey(null)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setError(null)
    setStatus(result.data)
    const match = result.data.candidates.find(
      (item) => item.name === speakerName && item.styleName === styleName && item.previewBase64,
    )
    if (match?.previewBase64) {
      setPreviewCache((current) => ({ ...current, [cacheKey]: match.previewBase64! }))
      setPlaying(cacheKey)
    }
    setNote(result.data.detail)
  }

  const confirmDefault = async (speakerName: string, styleName: string) => {
    setBusyKey(`default-${speakerName}`)
    setNote(null)
    const result = await window.asf!.voiceBootstrap.selectDefault({
      speakerName,
      styleName,
      params,
    })
    setBusyKey(null)
    if (!result.ok) setError(result.error.message)
    else {
      setError(null)
      setStatus(result.data)
      setNote(`Đã chọn giọng mặc định: ${result.data.speakerName} / ${result.data.styleName}`)
    }
  }

  const busy = busyKey !== null

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          Tải thư viện giọng (.vvm) chính thức từ GitHub VOICEVOX/voicevox_vvm, cài vào máy, nghe thử rồi chọn giọng
          mặc định. Mã kiểu giọng lấy từ engine, không ghi cứng. Không tải từ nguồn không chính thức.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      {note ? <div className="banner ok">{note}</div> : null}

      <section className="panel stack">
        <strong>A. Trạng thái engine</strong>
        <p>
          {status?.installed ? 'Đã cài' : 'Chưa cài'}
          {' · '}
          phiên bản {status?.engineVersion || '—'}
          {' · '}
          Mặc định: {status?.ready ? `${status.speakerName} / ${status.styleName}` : 'chưa chọn'}
        </p>
        <p className="muted">{status?.detail || 'Đang đọc trạng thái…'}</p>
        {installing ? (
          <div className="meter" aria-label="Tiến trình Engine">
            <span style={{ width: `${Math.max(0, Math.min(100, status?.progress ?? 0))}%` }} />
          </div>
        ) : null}
        <div className="row">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void installEngine(false)}>
            Cài hoặc sửa engine
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void installEngine(true)}>
            Cài lại Engine CPU
          </button>
        </div>
      </section>

      <section className="panel stack">
        <strong>B. Thư viện giọng</strong>
        <p className="muted">
          Release VVM {library?.releaseTag || '—'}
          {freeGb ? ` · ổ trống ~${freeGb} GB` : ''}
          {library?.modelDir ? ` · model: ${library.modelDir}` : ' · chưa có thư mục model'}
        </p>
        <div className="row">
          <button
            type="button"
            className="btn-primary"
            disabled={busy || selectedIds.length === 0}
            onClick={() => void download(selectedIds)}
          >
            Tải các gói đã chọn ({selectedIds.length})
          </button>
        </div>
        {(library?.packages ?? []).map((pack) => (
          <div key={pack.id} className="stack" style={{ borderTop: '1px solid var(--border)', paddingTop: '0.75rem' }}>
            <div className="row wrap">
              <label className="row">
                <input
                  type="checkbox"
                  checked={selectedIds.includes(pack.id)}
                  disabled={pack.downloaded || !pack.downloadUrl}
                  onChange={() => toggleSelect(pack.id)}
                />
                <strong>
                  {pack.fileName} · {pack.speakers.map((item) => item.name).join(', ')}
                </strong>
              </label>
            </div>
            <p className="muted">
              {pack.downloaded ? 'Đã tải' : 'Có thể tải'}
              {' · '}
              Engine: {pack.recognized ? `đã nhận (${pack.recognizedSpeakers.join(', ')})` : 'chưa nhận'}
              {' · '}
              {(pack.bytes / (1024 * 1024)).toFixed(0)} MB
              {pack.sha256 ? ` · sha256 ${pack.sha256.slice(0, 10)}…` : ''}
            </p>
            <p className="muted">{pack.detail}</p>
            {pack.status === 'downloading' || pack.status === 'verifying' || pack.status === 'installing' ? (
              <div className="meter" aria-label={`Tải ${pack.fileName}`}>
                <span style={{ width: `${Math.max(0, Math.min(100, pack.progress))}%` }} />
              </div>
            ) : null}
            {pack.errorMessage ? <p className="banner">{pack.errorMessage}</p> : null}
            <div className="row">
              <button
                type="button"
                className="btn"
                disabled={busy || pack.downloaded || !pack.downloadUrl}
                onClick={() => void download([pack.id])}
              >
                Tải
              </button>
              <button
                type="button"
                className="btn"
                disabled={pack.status !== 'downloading'}
                onClick={() => void cancel(pack.id)}
              >
                Hủy
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || !pack.downloaded}
                onClick={() => void remove(pack.id)}
              >
                Gỡ
              </button>
            </div>
            <p className="muted">
              License: {pack.publisher} ·{' '}
              <a href={pack.modelLicenseUrl} target="_blank" rel="noreferrer">
                điều khoản model
              </a>
            </p>
          </div>
        ))}
      </section>

      <section className="panel stack">
        <strong>C. Nghe thử và chọn giọng</strong>
        <p className="muted">Chỉ hiện giọng mà engine đã nhận diện.</p>
        <div className="row wrap">
          <label className="field">
            Tốc độ
            <input
              type="number"
              step="0.01"
              min="0.7"
              max="1.2"
              value={params.speedScale}
              onChange={(event) => setParams({ ...params, speedScale: Number(event.target.value) })}
            />
          </label>
          <label className="field">
            Cao độ
            <input
              type="number"
              step="0.01"
              min="-0.15"
              max="0.1"
              value={params.pitchScale}
              onChange={(event) => setParams({ ...params, pitchScale: Number(event.target.value) })}
            />
          </label>
          <label className="field">
            Ngữ điệu
            <input
              type="number"
              step="0.05"
              min="0.6"
              max="1.4"
              value={params.intonationScale}
              onChange={(event) => setParams({ ...params, intonationScale: Number(event.target.value) })}
            />
          </label>
        </div>
        <label className="field">
          Đoạn thử chung
          <textarea readOnly rows={5} value={status?.previewText ?? ''} />
        </label>
        {(library?.recognizedSpeakers ?? []).length === 0 ? (
          <p className="muted">Chưa có giọng ưu tiên nào được engine nhận diện. Hãy tải gói rồi cài hoặc sửa engine.</p>
        ) : (
          library?.recognizedSpeakers.map((speaker) => {
            const styleName = stylePick[speaker.name] ?? speaker.styles.find((item) => item.name === 'ノーマル')?.name ?? speaker.styles[0]?.name ?? ''
            const cacheKey = `${speaker.name}::${styleName}`
            const styleId = speaker.styles.find((item) => item.name === styleName)?.id
            return (
              <div key={speaker.speakerUuid} className="stack" style={{ borderTop: '1px solid var(--border)', paddingTop: '0.75rem' }}>
                <p>
                  <strong>{speaker.name}</strong>
                  {styleId != null ? ` · style ID ${styleId} (từ API)` : ''}
                  {status?.ready && status.speakerName === speaker.name && status.styleName === styleName
                    ? ' · mặc định'
                    : ''}
                </p>
                <p className="muted">
                  {speaker.credit} · {speaker.commercialNote}
                </p>
                <label className="field">
                  Kiểu
                  <select
                    value={styleName}
                    onChange={(event) => setStylePick((current) => ({ ...current, [speaker.name]: event.target.value }))}
                  >
                    {speaker.styles.map((style) => (
                      <option key={style.id} value={style.name}>
                        {style.name} (#{style.id})
                      </option>
                    ))}
                  </select>
                </label>
                <div className="row">
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy || !styleName}
                    onClick={() => void previewSpeaker(speaker.name, styleName)}
                  >
                    {busyKey === cacheKey ? 'Đang tạo…' : 'Nghe thử'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={!previewCache[cacheKey]}
                    onClick={() => setPlaying(cacheKey)}
                  >
                    Phát
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || !previewCache[cacheKey]}
                    onClick={() => void confirmDefault(speaker.name, styleName)}
                  >
                    Chọn làm mặc định
                  </button>
                </div>
                {playing === cacheKey && previewCache[cacheKey] ? (
                  <audio controls autoPlay src={`data:audio/wav;base64,${previewCache[cacheKey]}`} />
                ) : null}
              </div>
            )
          })
        )}
      </section>

      <section className="panel stack">
        <strong>D. Giọng mặc định</strong>
        {status?.ready ? (
          <>
            <p>
              {status.speakerName} / {status.styleName}
              {status.speakerId != null ? ` (#${status.speakerId})` : ''}
            </p>
            <p className="muted">{status.credit || '—'}</p>
            {status.previewBase64 ? <audio controls src={`data:audio/wav;base64,${status.previewBase64}`} /> : null}
          </>
        ) : (
          <p className="muted">Chưa chọn giọng mặc định. Mục Tạo video sẽ yêu cầu chọn giọng.</p>
        )}
      </section>
    </div>
  )
}
