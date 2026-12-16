import { useEffect, useMemo, useRef, useState } from 'react'
import type { SoundEffectDesk, SoundEffectRecord, SoundLibraryProgress } from '../../../shared/types'
import { autoSoundDuration, matchSoundRecipe, recipeLabel } from '../../../shared/sound-effects'

type Tab = 'explore' | 'history' | 'favorites'

function formatSec(value: number): string {
  return `${value.toFixed(value >= 10 ? 0 : 1)}s`
}

function Wave({ peaks }: { peaks: number[] }) {
  const bars = peaks.length > 0 ? peaks : Array.from({ length: 48 }, () => 0.15)
  return (
    <div className="sfx-wave" aria-hidden="true">
      {bars.map((peak, index) => (
        <span key={index} style={{ height: `${Math.max(12, peak * 100)}%` }} />
      ))}
    </div>
  )
}

export function SoundEffectsScreen() {
  const [desk, setDesk] = useState<SoundEffectDesk | null>(null)
  const [tab, setTab] = useState<Tab>('explore')
  const [category, setCategory] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [prompt, setPrompt] = useState('')
  const [durationMode, setDurationMode] = useState<'auto' | 'fixed'>('auto')
  const [duration, setDuration] = useState(3)
  const [loop, setLoop] = useState(false)
  const [influence, setInfluence] = useState(0.3)
  const [source, setSource] = useState<'local' | 'elevenlabs'>('local')
  const [model, setModel] = useState<'eleven_text_to_sound_v3' | 'eleven_text_to_sound_v2'>('eleven_text_to_sound_v3')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncText, setSyncText] = useState<string | null>(null)
  const [playingId, setPlayingId] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const urlRef = useRef<string | null>(null)

  const load = async () => {
    const result = await window.asf!.soundEffects.desk()
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setDesk(result.data)
  }

  const syncLibrary = async (force: boolean) => {
    setSyncing(true)
    setSyncText(force ? 'Đang cập nhật thư viện miễn phí…' : 'Đang kiểm tra hiệu ứng miễn phí mới…')
    const result = await window.asf!.soundEffects.syncLibrary({ force })
    setSyncing(false)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setDesk(result.data)
    setSyncText(
      result.data.libraryCount > 0
        ? `Thư viện miễn phí: ${result.data.libraryCount} hiệu ứng. Mỗi dòng có chú thích để chọn.`
        : 'Chưa tải được hiệu ứng miễn phí. Kiểm tra mạng rồi bấm Cập nhật.',
    )
  }

  useEffect(() => {
    const stopProgress = window.asf!.soundEffects.onSyncProgress((progress: SoundLibraryProgress) => {
      setSyncText(progress.detail)
    })
    void load().then(async () => {
      const result = await window.asf!.soundEffects.desk()
      if (result.ok && result.data.autoUpdate) await syncLibrary(false)
      else if (result.ok) setSyncText('Tự cập nhật đang tắt. Hiệu ứng đã tải vẫn dùng được. Bấm Cập nhật ngay nếu muốn lấy thêm.')
    })
    return () => {
      stopProgress()
      audioRef.current?.pause()
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    }
  }, [])

  const items = desk?.items ?? []
  const folded = query.trim().toLowerCase()

  const visible = useMemo(() => {
    const sourceItems =
      tab === 'favorites' ? items.filter((item) => item.favorite) : tab === 'history' ? items : items
    return sourceItems.filter((item) => {
      if (tab === 'explore' && item.source !== 'library') return false
      if (tab === 'history' && item.source === 'library') return false
      if (category && item.category !== category) return false
      if (!folded) return true
      return `${item.title} ${item.note} ${item.prompt} ${item.recipe}`.toLowerCase().includes(folded)
    })
  }, [items, tab, category, folded])

  const presets = useMemo(() => {
    return (desk?.presets ?? []).filter((preset) => {
      if (category && preset.category !== category) return false
      if (!folded) return true
      return `${preset.title} ${preset.prompt}`.toLowerCase().includes(folded)
    })
  }, [desk, category, folded])

  const stop = () => {
    audioRef.current?.pause()
    setPlayingId(null)
  }

  const playRecord = async (item: SoundEffectRecord) => {
    if (playingId === item.id) {
      stop()
      return
    }
    const result = await window.asf!.soundEffects.audio({ id: item.id })
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    const binary = Uint8Array.from(atob(result.data.base64), (char) => char.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([binary], { type: result.data.mime }))
    urlRef.current = url
    const audio = audioRef.current ?? new Audio()
    audioRef.current = audio
    audio.src = url
    audio.loop = item.loop
    audio.onended = () => setPlayingId(null)
    await audio.play()
    setPlayingId(item.id)
    setError(null)
  }

  const generate = async (nextPrompt = prompt, nextDuration: number | null = durationMode === 'auto' ? null : duration, nextLoop = loop) => {
    const text = nextPrompt.trim()
    if (text.length < 3) {
      setError('Nhập mô tả hiệu ứng trước khi tạo.')
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    const result = await window.asf!.soundEffects.generate({
      prompt: text,
      durationSec: nextDuration,
      loop: nextLoop,
      promptInfluence: influence,
      source,
      model,
      seed: Date.now() % 100000,
    })
    setBusy(false)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setPrompt(text)
    setTab('history')
    setNotice(
      result.data.source === 'local'
        ? `Đã tạo trên máy · ${result.data.recipe} · ${formatSec(result.data.durationSec)}.`
        : `Đã tạo bằng ElevenLabs · ${formatSec(result.data.durationSec)}.`,
    )
    await load()
    await playRecord(result.data)
  }

  const saveKey = async () => {
    const result = await window.asf!.soundEffects.setKey({ key })
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setKey('')
    setDesk(result.data)
    setNotice('Đã lưu khóa API. Khóa không hiện lại trên màn hình.')
  }

  const recipeHint = prompt.trim().length >= 3 ? matchSoundRecipe(prompt) : null
  const autoHint = prompt.trim().length >= 3 ? autoSoundDuration(prompt) : null

  return (
    <div className="sfx stack">
      <p className="sfx-lead">
        Mô tả âm thanh bằng lời, chọn độ dài và tạo hiệu ứng. Bản trên máy chạy ngay, không cần tài khoản. ElevenLabs cho
        âm thanh sát mô tả hơn khi bạn có khóa API.
      </p>

      <section className="panel sfx-maker stack">
        <div className="sfx-maker-head">
          <strong>Tạo hiệu ứng</strong>
          <div className="tts-segment" role="group" aria-label="Nơi tạo">
            <button type="button" className={source === 'local' ? 'active' : ''} onClick={() => setSource('local')}>
              Trên máy
            </button>
            <button type="button" className={source === 'elevenlabs' ? 'active' : ''} onClick={() => setSource('elevenlabs')}>
              ElevenLabs
            </button>
          </div>
        </div>
        <label className="field">
          <span>Mô tả</span>
          <textarea
            value={prompt}
            maxLength={450}
            placeholder="Ví dụ: mưa nhẹ gõ lên cửa sổ trong phòng yên, hoặc tiếng vút nhanh khi chuyển cảnh"
            onChange={(event) => setPrompt(event.target.value)}
          />
          <small className="tts-help">
            Viết hành động, nơi chốn và cảm giác. Càng cụ thể thì hiệu ứng càng đúng ý.
            {recipeHint && source === 'local' ? ` Máy sẽ dựng kiểu «${recipeLabel(recipeHint)}».` : ''}
          </small>
        </label>
        <div className="sfx-controls">
          <label className="field">
            <span>Thời lượng</span>
            <select
              value={durationMode}
              onChange={(event) => setDurationMode(event.target.value === 'fixed' ? 'fixed' : 'auto')}
            >
              <option value="auto">Tự chọn theo mô tả{autoHint ? ` · khoảng ${formatSec(autoHint)}` : ''}</option>
              <option value="fixed">Tự đặt</option>
            </select>
            <small className="tts-help">Từ 0,5 đến 30 giây. Tự chọn sẽ lấy độ dài hợp với loại âm thanh.</small>
          </label>
          {durationMode === 'fixed' ? (
            <label className="field">
              <span>Số giây</span>
              <input
                type="number"
                min={0.5}
                max={30}
                step={0.1}
                value={duration}
                onChange={(event) => setDuration(Number(event.target.value))}
              />
            </label>
          ) : null}
          <label className="field">
            <span>Độ bám mô tả · {influence.toFixed(2)}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={influence}
              onChange={(event) => setInfluence(Number(event.target.value))}
            />
            <small className="tts-help">Cao thì bám sát câu mô tả. Thấp thì biến tấu nhiều hơn giữa các lần tạo.</small>
          </label>
          <label className="vt-check row">
            <input type="checkbox" checked={loop} onChange={(event) => setLoop(event.target.checked)} />
            Lặp liền mạch
            <small className="tts-help">Dùng cho mưa, gió, lửa. Khi bật, ElevenLabs dùng model v2 vì v3 chưa lặp được.</small>
          </label>
        </div>
        {source === 'elevenlabs' ? (
          <div className="sfx-key stack">
            <label className="field">
              <span>Model</span>
              <select value={model} disabled={loop} onChange={(event) => setModel(event.target.value as typeof model)}>
                <option value="eleven_text_to_sound_v3">SFX v3 — bám mô tả nhiều bước tốt hơn</option>
                <option value="eleven_text_to_sound_v2">SFX v2 — dùng khi cần lặp</option>
              </select>
            </label>
            {desk?.hasElevenLabsKey ? (
              <div className="row">
                <span className="tag ok">Đã lưu khóa API</span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void window.asf!.soundEffects.clearKey().then((result) => {
                      if (result.ok) setDesk(result.data)
                    })
                  }}
                >
                  Xóa khóa
                </button>
              </div>
            ) : (
              <label className="field">
                <span>Khóa API ElevenLabs</span>
                <input type="password" value={key} autoComplete="off" onChange={(event) => setKey(event.target.value)} />
                <small className="tts-help">Lấy khóa trong tài khoản ElevenLabs. Khóa được mã hóa trên máy, không ghi vào nhật ký.</small>
                <button type="button" className="btn" disabled={key.trim().length < 8} onClick={() => void saveKey()}>
                  Lưu khóa
                </button>
              </label>
            )}
          </div>
        ) : (
          <p className="tts-help">Tạo trên máy không gửi mô tả ra ngoài. Âm thanh là bản dựng cục bộ, không phải model ElevenLabs.</p>
        )}
        <div className="row">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void generate()}>
            {busy ? 'Đang tạo…' : 'Tạo hiệu ứng'}
          </button>
        </div>
      </section>

      {error ? (
        <div className="banner" role="alert">
          {error}
        </div>
      ) : null}
      {notice ? <div className="notice">{notice}</div> : null}

      <div className="sfx-tabs" role="tablist">
        {(
          [
            ['explore', 'Khám phá'],
            ['history', 'Lịch sử'],
            ['favorites', 'Yêu thích'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      <div className="sfx-cats">
        <button type="button" className={!category ? 'active' : ''} onClick={() => setCategory(null)}>
          Tất cả
        </button>
        {(desk?.categories ?? []).map((item) => (
          <button
            key={item.id}
            type="button"
            className={category === item.id ? 'active' : ''}
            title={item.hint}
            onClick={() => setCategory(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <label className="field">
        <span>Tìm hiệu ứng</span>
        <input value={query} placeholder="Tìm theo mô tả" onChange={(event) => setQuery(event.target.value)} />
      </label>

      <section className="panel sfx-sync">
        <div>
          <strong>Thư viện miễn phí</strong>
          <p className="tts-help">
            Khi bật, app tự lấy hiệu ứng từ Wikimedia Commons và Internet Archive lúc mở trang này, rồi kiểm tra lại sau mỗi 3 ngày.
            Khi tắt, app không tự tải. Chỉ giữ file giấy phép công cộng hoặc CC0. Mỗi hiệu ứng có chú thích: nghe thấy gì, dùng khi nào, dài bao lâu, nguồn nào.
          </p>
          {syncText ? <p className="tts-help">{syncText}</p> : null}
        </div>
        <div className="sfx-sync-actions">
          <div className="tts-segment" role="group" aria-label="Tự cập nhật thư viện">
            <button
              type="button"
              className={desk?.autoUpdate !== false ? 'active' : ''}
              onClick={() => {
                void window.asf!.soundEffects.setAutoUpdate({ enabled: true }).then((result) => {
                  if (!result.ok) return setError(result.error.message)
                  setDesk(result.data)
                  setSyncText('Đã bật tự cập nhật.')
                  void syncLibrary(false)
                })
              }}
            >
              Bật
            </button>
            <button
              type="button"
              className={desk?.autoUpdate === false ? 'active' : ''}
              onClick={() => {
                void window.asf!.soundEffects.setAutoUpdate({ enabled: false }).then((result) => {
                  if (!result.ok) return setError(result.error.message)
                  setDesk(result.data)
                  setSyncText('Đã tắt tự cập nhật. Lần cập nhật đang chạy sẽ dừng sau file hiện tại.')
                })
              }}
            >
              Tắt
            </button>
          </div>
          <button type="button" className="btn" disabled={syncing} onClick={() => void syncLibrary(true)}>
            {syncing ? 'Đang cập nhật…' : 'Cập nhật ngay'}
          </button>
        </div>
      </section>

      {tab === 'explore' ? (
        <section className="stack">
          <h2 className="section-title">Gợi ý để tạo</h2>
          <div className="sfx-list">
            {presets.map((preset) => (
              <article key={preset.id} className="sfx-row">
                <button
                  type="button"
                  className="sfx-play"
                  disabled={busy}
                  aria-label={`Tạo và nghe ${preset.title}`}
                  onClick={() => {
                    setPrompt(preset.prompt)
                    setLoop(preset.loop)
                    setDurationMode('fixed')
                    setDuration(preset.durationSec)
                    void generate(preset.prompt, preset.durationSec, preset.loop)
                  }}
                >
                  ▶
                </button>
                <div className="sfx-copy">
                  <strong>{preset.title}</strong>
                  <span>{preset.prompt}</span>
                  <span>Chú thích: gợi ý để tự tạo. Bấm phát để máy dựng âm thanh theo câu này.</span>
                </div>
                <span className="sfx-meta">{formatSec(preset.durationSec)}</span>
                <span className="sfx-meta">{preset.loop ? 'Lặp' : 'Một lần'}</span>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      <section className="stack">
        <h2 className="section-title">
          {tab === 'favorites' ? 'Đã lưu yêu thích' : tab === 'explore' ? 'Hiệu ứng miễn phí đã tải' : 'Đã tạo'}
        </h2>
        {visible.length === 0 ? (
          <p className="muted">
            {tab === 'explore'
              ? 'Chưa có hiệu ứng miễn phí. Bấm Cập nhật ngay, hoặc chọn một gợi ý để tự tạo.'
              : 'Chưa có hiệu ứng ở mục này. Chọn một gợi ý hoặc tự viết mô tả rồi bấm Tạo hiệu ứng.'}
          </p>
        ) : (
          <div className="sfx-list">
            {visible.map((item) => (
              <article key={item.id} className="sfx-row">
                <button type="button" className="sfx-play" aria-label={playingId === item.id ? 'Dừng' : 'Nghe'} onClick={() => void playRecord(item)}>
                  {playingId === item.id ? '■' : '▶'}
                </button>
                <div className="sfx-copy">
                  <strong>{item.title || item.prompt}</strong>
                  <span>{item.note}</span>
                  <span>
                    {item.source === 'library' ? item.sourceName : item.source === 'local' ? 'Trên máy' : 'ElevenLabs'} ·{' '}
                    {item.license || item.recipe}
                    {item.loop ? ' · nên để lặp' : ''}
                  </span>
                </div>
                <Wave peaks={item.peaks} />
                <span className="sfx-meta">{formatSec(item.durationSec)}</span>
                <span className="sfx-meta">{item.plays} lần nghe</span>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    void window.asf!.soundEffects.setFavorite({ id: item.id, favorite: !item.favorite }).then((result) => {
                      if (result.ok) setDesk(result.data)
                    })
                  }}
                >
                  {item.favorite ? 'Bỏ thích' : 'Yêu thích'}
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    void window.asf!.soundEffects.download({ id: item.id }).then((result) => {
                      if (!result.ok) setError(result.error.message)
                      else setNotice(`Đã lưu ${result.data.filePath}`)
                    })
                  }}
                >
                  Tải xuống
                </button>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    void window.asf!.soundEffects.remove({ id: item.id }).then((result) => {
                      if (result.ok) {
                        if (playingId === item.id) stop()
                        setDesk(result.data)
                      }
                    })
                  }}
                >
                  Xóa
                </button>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
