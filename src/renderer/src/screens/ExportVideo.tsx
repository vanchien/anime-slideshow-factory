import { useEffect, useMemo, useRef, useState } from 'react'
import {
  SLIDESHOW_ASPECTS,
  SLIDESHOW_FONT_DEFAULT,
  SLIDESHOW_FONT_MAX,
  SLIDESHOW_FONT_MIN,
  SLIDESHOW_RESOLUTIONS,
  SLIDESHOW_SPEED_MAX,
  SLIDESHOW_SPEED_MIN,
  SLIDESHOW_SPEEDS,
  SLIDESHOW_SUB_PRESETS,
  defaultSlideshowSubStyle,
  hexToRgba,
  openingSubtitleCues,
  parseSlideshowSubStyle,
  slideshowFrameSize,
  subtitleFontPx,
  subtitleWrapChars,
  type SlideshowAspect,
  type SlideshowExportProgress,
  type SlideshowRecentAudio,
  type SlideshowResolution,
  type SlideshowSubPreset,
  type SlideshowSubStyle,
} from '../../../shared/slideshow-export'

const SUB_STYLE_KEY = 'asf.slideshow.subStyle'

function loadSubStyle(): SlideshowSubStyle {
  try {
    return parseSlideshowSubStyle(JSON.parse(localStorage.getItem(SUB_STYLE_KEY) || ''))
  } catch {
    return defaultSlideshowSubStyle()
  }
}

type AudioTrack = {
  filePath: string
  fileName: string
  durationMs: number
  script: string
  scriptFileName?: string
}

export function ExportVideoScreen() {
  const [audioTracks, setAudioTracks] = useState<AudioTrack[]>([])
  const [imagePaths, setImagePaths] = useState<string[]>([])
  const [script, setScript] = useState('')
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(true)
  const [fontSize, setFontSize] = useState(String(SLIDESHOW_FONT_DEFAULT))
  const [subStyle, setSubStyle] = useState<SlideshowSubStyle>(loadSubStyle)
  const [speed, setSpeed] = useState('1')
  const [resolution, setResolution] = useState<SlideshowResolution>('1080')
  const [aspect, setAspect] = useState<SlideshowAspect>('16:9')
  const [outputDir, setOutputDir] = useState(() => localStorage.getItem('asf.slideshow.outputDir') || '')
  const [recent, setRecent] = useState<SlideshowRecentAudio[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [progress, setProgress] = useState<SlideshowExportProgress | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewStageWidth, setPreviewStageWidth] = useState(720)
  const [previewIndex, setPreviewIndex] = useState(0)
  const exporting = useRef(false)
  const filledLatest = useRef(false)
  const scriptEdited = useRef(false)
  const previewStageRef = useRef<HTMLDivElement>(null)

  const durationMs = audioTracks.reduce((sum, track) => sum + (track.durationMs || 0), 0)

  const patchSub = (partial: Partial<SlideshowSubStyle>) => {
    const next = parseSlideshowSubStyle({ ...subStyle, ...partial })
    setSubStyle(next)
    localStorage.setItem(SUB_STYLE_KEY, JSON.stringify(next))
  }

  useEffect(() => {
    void window.asf!.slideshow.listRecentAudio().then((result) => {
      if (!result.ok) return
      setRecent(result.data)
      const latest = result.data[0]
      if (!latest || filledLatest.current) return
      filledLatest.current = true
      const track: AudioTrack = {
        filePath: latest.filePath,
        fileName: latest.fileName,
        durationMs: latest.durationMs,
        script: latest.script,
      }
      setAudioTracks([track])
      if (latest.script) setScript(latest.script)
      setNote(
        `Đã lấy TTS mới nhất: ${latest.fileName}${
          latest.durationMs ? ` · ${Math.round(latest.durationMs / 1000)}s` : ''
        }${latest.script ? ' · phụ đề từ kịch bản' : ''}. Có thể thêm audio khác theo thứ tự.`,
      )
    })
    return window.asf!.slideshow.onExportProgress((next) => {
      if (!exporting.current) return
      setProgress(next)
      setNote(next.detail)
    })
  }, [])

  const previewFrame = slideshowFrameSize(aspect, '1080')
  const fontPxLive = Number(fontSize) || SLIDESHOW_FONT_DEFAULT
  const previewCues = useMemo(
    () => openingSubtitleCues(script, 10_000, subtitleWrapChars(previewFrame.width, previewFrame.height, fontPxLive)),
    [script, fontPxLive, previewFrame.width, previewFrame.height],
  )

  useEffect(() => {
    const node = previewStageRef.current
    if (!node) return
    const measure = () => setPreviewStageWidth(Math.max(280, node.clientWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [aspect])

  useEffect(() => {
    setPreviewIndex(0)
  }, [script, fontPxLive, aspect])

  useEffect(() => {
    if (previewCues.length <= 1) return
    const cue = previewCues[previewIndex % previewCues.length]
    const hold = Math.max(1200, (cue?.endMs ?? 2500) - (cue?.startMs ?? 0))
    const timer = window.setTimeout(() => {
      setPreviewIndex((current) => (current + 1) % previewCues.length)
    }, hold)
    return () => window.clearTimeout(timer)
  }, [previewCues, previewIndex])

  const showError = (message: string) => {
    exporting.current = false
    setBusy(false)
    setProgress(null)
    setError(message)
    setNote(null)
  }

  const syncScriptFromTracks = (tracks: AudioTrack[]) => {
    if (scriptEdited.current) return
    const joined = tracks
      .map((track) => track.script.trim())
      .filter(Boolean)
      .join('\n')
    if (joined) setScript(joined)
  }

  const upsertTracks = (incoming: AudioTrack[], replace = false) => {
    setAudioTracks((current) => {
      const base = replace ? [] : current
      const seen = new Set(base.map((track) => track.filePath))
      const next = [...base]
      for (const track of incoming) {
        if (seen.has(track.filePath)) continue
        seen.add(track.filePath)
        next.push(track)
      }
      syncScriptFromTracks(next)
      return next
    })
  }

  const moveTrack = (index: number, delta: number) => {
    setAudioTracks((current) => {
      const target = index + delta
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      const [item] = next.splice(index, 1)
      if (!item) return current
      next.splice(target, 0, item)
      syncScriptFromTracks(next)
      return next
    })
  }

  const removeTrack = (index: number) => {
    setAudioTracks((current) => {
      const next = current.filter((_, itemIndex) => itemIndex !== index)
      syncScriptFromTracks(next)
      return next
    })
  }

  const moveImage = (index: number, delta: number) => {
    setImagePaths((current) => {
      const target = index + delta
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      const [item] = next.splice(index, 1)
      if (!item) return current
      next.splice(target, 0, item)
      return next
    })
  }

  const pickAudios = async () => {
    setError(null)
    const result = await window.asf!.slideshow.pickAudios()
    if (!result.ok) {
      if (/hủy/i.test(result.error.message)) return
      return showError(result.error.message)
    }
    upsertTracks(result.data.tracks)
    const seconds = result.data.tracks.reduce((sum, track) => sum + track.durationMs, 0)
    setNote(`Đã thêm ${result.data.tracks.length} audio · ~${Math.round(seconds / 1000)}s. Kéo thứ tự bằng nút lên/xuống nếu cần.`)
  }

  const useRecent = async (row: SlideshowRecentAudio) => {
    let duration = row.durationMs
    if (!duration) {
      const probed = await window.asf!.slideshow.probeDuration({ filePath: row.filePath })
      if (probed.ok) duration = probed.data.durationMs
    }
    upsertTracks([
      {
        filePath: row.filePath,
        fileName: row.fileName,
        durationMs: duration,
        script: row.script,
      },
    ])
    setNote(`Đã thêm ${row.fileName}${duration ? ` · ${Math.round(duration / 1000)}s` : ''}`)
  }

  const setImages = (paths: string[]) => {
    setImagePaths((current) => {
      const seen = new Set(current)
      const next = [...current]
      for (const path of paths) {
        if (seen.has(path)) continue
        seen.add(path)
        next.push(path)
      }
      return next
    })
    setNote('Đã thêm ảnh theo thứ tự. Dùng Lên/Xuống nếu muốn đổi chỗ.')
  }

  const pickImages = async () => {
    setError(null)
    const result = await window.asf!.slideshow.pickImages()
    if (!result.ok) {
      if (/hủy/i.test(result.error.message)) return
      return showError(result.error.message)
    }
    setImages(result.data.paths)
  }

  const pickImageFolder = async () => {
    setError(null)
    const result = await window.asf!.slideshow.pickImageFolder()
    if (!result.ok) {
      if (/hủy/i.test(result.error.message)) return
      return showError(result.error.message)
    }
    setImages(result.data.paths)
  }

  const pickOutputFolder = async () => {
    setError(null)
    const result = await window.asf!.slideshow.pickOutputFolder()
    if (!result.ok) {
      if (/hủy/i.test(result.error.message)) return
      return showError(result.error.message)
    }
    setOutputDir(result.data.dir)
    localStorage.setItem('asf.slideshow.outputDir', result.data.dir)
    setNote(`Thư mục xuất: ${result.data.dir}`)
  }

  const importScript = async () => {
    const result = await window.asf!.slideshow.importScript()
    if (!result.ok) {
      if (/hủy/i.test(result.error.message)) return
      return showError(result.error.message)
    }
    setScript(result.data.text)
    scriptEdited.current = true
    setNote(`Đã nhập kịch bản: ${result.data.fileName}. Sửa ô này sẽ gộp phụ đề thành một khối.`)
  }

  const applyTrackScripts = (next: AudioTrack[], note: string) => {
    scriptEdited.current = false
    setAudioTracks(next)
    const joined = next
      .map((track) => track.script.trim())
      .filter(Boolean)
      .join('\n')
    setScript(joined)
    setNote(note)
  }

  const importScripts = async () => {
    if (audioTracks.length === 0) return showError('Thêm audio trước, rồi chọn TXT theo cùng thứ tự.')
    const result = await window.asf!.slideshow.importScripts()
    if (!result.ok) {
      if (/hủy/i.test(result.error.message)) return
      return showError(result.error.message)
    }
    const files = result.data.files
    const next = audioTracks.map((track, index) => {
      const file = files[index]
      if (!file) return track
      return { ...track, script: file.text, scriptFileName: file.fileName }
    })
    const attached = Math.min(files.length, next.length)
    const extra = files.length - next.length
    applyTrackScripts(
      next,
      extra > 0
        ? `Đã gắn ${attached} TXT theo thứ tự audio. ${extra} file thừa vì ít audio hơn.`
        : `Đã gắn ${attached}/${next.length} TXT — mỗi file khớp một audio.`,
    )
  }

  const attachScript = async (index: number) => {
    const result = await window.asf!.slideshow.importScript()
    if (!result.ok) {
      if (/hủy/i.test(result.error.message)) return
      return showError(result.error.message)
    }
    const next = audioTracks.map((track, itemIndex) =>
      itemIndex === index
        ? { ...track, script: result.data.text, scriptFileName: result.data.fileName }
        : track,
    )
    applyTrackScripts(next, `Đã gắn ${result.data.fileName} vào audio ${index + 1}.`)
  }

  const updateTrackScript = (index: number, text: string) => {
    const next = audioTracks.map((track, itemIndex) => (itemIndex === index ? { ...track, script: text } : track))
    scriptEdited.current = false
    setAudioTracks(next)
    setScript(next.map((track) => track.script.trim()).filter(Boolean).join('\n'))
  }

  const makePreview = async () => {
    const joined = scriptEdited.current
      ? script
      : audioTracks.map((track) => track.script.trim()).filter(Boolean).join('\n') || script
    if (!joined.trim()) return showError('Chưa có phụ đề để xem thử.')
    setBusy(true)
    setError(null)
    setNote('Đang tạo xem thử 10 giây — đúng kiểu chữ sẽ ghi vào video…')
    const result = await window.asf!.slideshow.previewClip({
      audioPath: audioTracks[0]?.filePath,
      audioPaths: audioTracks.map((track) => track.filePath),
      imagePaths,
      script: joined,
      scripts: scriptEdited.current ? undefined : audioTracks.map((track) => track.script),
      fontSize: Number(fontSize) || SLIDESHOW_FONT_DEFAULT,
      aspect,
      subStyle,
    })
    setBusy(false)
    if (!result.ok) return showError(result.error.message)
    setPreviewUrl(`data:video/mp4;base64,${result.data.base64}`)
    setNote(`Xem thử 10 giây · ${result.data.cueCount} câu · ${result.data.width}×${result.data.height}. Đây là chữ libass sẽ ghi lên video.`)
  }

  const exportVideo = async () => {
    if (audioTracks.length === 0) return showError('Thêm ít nhất một file audio.')
    if (imagePaths.length === 0) return showError('Import ít nhất một ảnh.')
    if (!outputDir) return showError('Chọn thư mục xuất video trước.')
    setBusy(true)
    setError(null)
    exporting.current = true
    setNote(
      audioTracks.length > 1
        ? `Đang ghép ${audioTracks.length} audio + ${imagePaths.length} ảnh thành một video…`
        : 'Đang xuất video…',
    )
    const result = await window.asf!.slideshow.export({
      audioPath: audioTracks[0]!.filePath,
      audioPaths: audioTracks.map((track) => track.filePath),
      imagePaths,
      script,
      scripts: scriptEdited.current ? undefined : audioTracks.map((track) => track.script),
      subtitlesEnabled,
      fontSize: Number(fontSize) || SLIDESHOW_FONT_DEFAULT,
      speed: Number(speed),
      resolution,
      aspect,
      outputDir,
      subStyle,
    })
    exporting.current = false
    setBusy(false)
    if (!result.ok) return showError(result.error.message)
    setProgress({ stage: 'done', current: 100, total: 100, percent: 100, detail: 'Đã xuất video.' })
    setNote(
      `Đã xuất ${result.data.fileName} · ${result.data.width}×${result.data.height} · ${result.data.imageCount} ảnh · ${Math.round(result.data.durationMs / 1000)}s${
        result.data.cueCount ? ` · ${result.data.cueCount} câu sub` : ''
      }. ${result.data.filePath}`,
    )
  }

  const size = slideshowFrameSize(aspect, resolution)
  const perImage =
    durationMs > 0 && imagePaths.length > 0 ? durationMs / imagePaths.length / 1000 : 0
  const fontPx = Number(fontSize) || SLIDESHOW_FONT_DEFAULT
  const scriptChars = Array.from(script.replace(/\s+/g, '')).length
  const missingScripts = audioTracks.filter((track) => !track.script.trim()).length
  const exportBlockers = [
    audioTracks.length === 0 ? 'chưa có audio' : '',
    imagePaths.length === 0 ? 'chưa có ảnh' : '',
    !outputDir ? 'chưa chọn thư mục xuất' : '',
    subtitlesEnabled && audioTracks.length > 0 && missingScripts > 0 ? `${missingScripts} audio chưa có phụ đề` : '',
  ].filter(Boolean)

  return (
    <div className="stack xv">
      <div className="page-head">
        <p>Làm lần lượt 4 bước: audio, ảnh, phụ đề, rồi xuất một file MP4.</p>
      </div>
      <ol className="xv-steps">
        <li className={audioTracks.length > 0 ? 'ready' : ''}>
          <strong>Âm thanh</strong>
          <span>{audioTracks.length > 0 ? `${audioTracks.length} file · ${Math.round(durationMs / 1000)}s` : 'Chưa chọn'}</span>
        </li>
        <li className={imagePaths.length > 0 ? 'ready' : ''}>
          <strong>Ảnh</strong>
          <span>{imagePaths.length > 0 ? `${imagePaths.length} ảnh` : 'Chưa chọn'}</span>
        </li>
        <li className={!subtitlesEnabled || (scriptChars > 0 && missingScripts === 0) ? 'ready' : ''}>
          <strong>Phụ đề</strong>
          <span>
            {!subtitlesEnabled ? 'Đang tắt' : scriptChars > 0 ? `${scriptChars} chữ` : 'Chưa có kịch bản'}
          </span>
        </li>
        <li className={outputDir ? 'ready' : ''}>
          <strong>Xuất</strong>
          <span>{outputDir ? 'Đã chọn thư mục' : 'Chưa chọn thư mục'}</span>
        </li>
      </ol>
      {error ? (
        <div className="banner" role="alert">
          {error}
        </div>
      ) : null}
      {note ? (
        <div className="banner ok" role="status">
          {note}
        </div>
      ) : null}
      {progress && busy ? (
        <div className="meter" aria-label="Tiến độ xuất">
          <span style={{ width: `${progress.percent}%` }} />
        </div>
      ) : null}

      <section className="panel stack">
        <strong>1. Audio theo thứ tự tập</strong>
        <p className="muted">
          Chọn nhiều file một lần. App sắp theo tên, bạn dùng Lên / Xuống nếu thứ tự chưa đúng. Các file được ghép liền thành một video.
        </p>
        <div className="row">
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void pickAudios()}>
            Thêm nhiều audio
          </button>
          <span className="muted">
            {audioTracks.length} file
            {durationMs ? ` · ${Math.round(durationMs / 1000)}s` : ''}
          </span>
        </div>
        {audioTracks.length === 0 ? (
          <p className="muted">Chưa có audio — app tự lấy file TTS mới nhất khi mở màn hình.</p>
        ) : (
          <ol className="stack" style={{ margin: 0, paddingLeft: '1.25rem' }}>
            {audioTracks.map((track, index) => (
              <li key={track.filePath}>
                <div className="row">
                  <span>
                    {index + 1}. {track.fileName}
                    {track.durationMs ? ` · ${Math.round(track.durationMs / 1000)}s` : ''}
                    {track.scriptFileName ? ` · ${track.scriptFileName}` : track.script ? ' · có kịch bản' : ''}
                  </span>
                  <button type="button" className="btn" disabled={busy || index === 0} onClick={() => moveTrack(index, -1)}>
                    Lên
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || index === audioTracks.length - 1}
                    onClick={() => moveTrack(index, 1)}
                  >
                    Xuống
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => removeTrack(index)}>
                    Xóa
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
        {recent.length > 0 ? (
          <label className="field">
            <span>Thêm audio đã tạo gần đây</span>
            <small className="tts-help">Chọn một file để thêm vào cuối danh sách. Không thay file đang có.</small>
            <select
              disabled={busy}
              value=""
              onChange={(event) => {
                const row = recent.find((item) => item.filePath === event.target.value)
                if (row) void useRecent(row)
              }}
            >
              <option value="">Chọn để thêm vào cuối danh sách…</option>
              {recent.map((item) => (
                <option key={item.filePath} value={item.filePath}>
                  {item.fileName}
                  {item.durationMs ? ` · ${Math.round(item.durationMs / 1000)}s` : ''}
                  {item.script ? ' · có kịch bản' : ''}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </section>

      <section className="panel stack">
        <strong>2. Ảnh theo thứ tự</strong>
        <p className="muted">Ảnh giữ đúng thứ tự bạn xếp. Thư mục được sắp theo tên (1, 2, 10…).</p>
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => void pickImages()}>
            Thêm ảnh
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void pickImageFolder()}>
            Import thư mục ảnh
          </button>
          <span className="muted">
            {imagePaths.length} ảnh
            {perImage > 0 ? ` · ~${perImage.toFixed(1)}s/ảnh` : ''}
          </span>
        </div>
        {imagePaths.length > 0 ? (
          <ol className="stack" style={{ margin: 0, paddingLeft: '1.25rem', maxHeight: 220, overflow: 'auto' }}>
            {imagePaths.map((path, index) => (
              <li key={path}>
                <div className="row">
                  <span>
                    {index + 1}. {path.split(/[/\\]/).pop()}
                  </span>
                  <button type="button" className="btn" disabled={busy || index === 0} onClick={() => moveImage(index, -1)}>
                    Lên
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy || index === imagePaths.length - 1}
                    onClick={() => moveImage(index, 1)}
                  >
                    Xuống
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() => setImagePaths((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                  >
                    Xóa
                  </button>
                </div>
              </li>
            ))}
          </ol>
        ) : null}
      </section>

      <section className="panel stack">
        <strong>3. Phụ đề</strong>
        <label className="row">
          <input
            type="checkbox"
            checked={subtitlesEnabled}
            disabled={busy}
            onChange={(event) => setSubtitlesEnabled(event.target.checked)}
          />
          Bật phụ đề trên video
        </label>
        <p className="muted">
          Mỗi ô là phụ đề của một file audio, đúng thứ tự phát. Video xuất ra dùng đúng chữ trong các ô này.
        </p>
        {audioTracks.length > 0 ? (
          <div className="stack" style={{ maxHeight: 520, overflow: 'auto', paddingRight: 4 }}>
            {audioTracks.map((track, index) => {
              const chars = Array.from(track.script.replace(/\s+/g, '')).length
              return (
                <label className="field" key={track.filePath}>
                  <span className="row">
                    <span>
                      {index + 1}. {track.fileName}
                      {track.scriptFileName ? ` ← ${track.scriptFileName}` : ''}
                      {` · ${chars ? `${chars} chữ` : 'chưa có TXT'}`}
                    </span>
                    <button type="button" className="btn" disabled={busy || !subtitlesEnabled} onClick={() => void attachScript(index)}>
                      Gắn TXT
                    </button>
                  </span>
                  <textarea
                    rows={Math.min(
                      16,
                      Math.max(6, track.script.split(/\n/).length, Math.ceil(Array.from(track.script).length / 42)),
                    )}
                    value={track.script}
                    disabled={busy || !subtitlesEnabled}
                    onChange={(event) => updateTrackScript(index, event.target.value)}
                    placeholder={`Dán hoặc gắn TXT cho audio ${index + 1}.`}
                  />
                </label>
              )
            })}
          </div>
        ) : (
          <textarea
            rows={8}
            value={script}
            disabled={busy || !subtitlesEnabled}
            onChange={(event) => {
              scriptEdited.current = true
              setScript(event.target.value)
            }}
            placeholder="Thêm audio rồi gắn TXT, hoặc dán phụ đề vào đây."
          />
        )}
        <div className="row">
          <button type="button" className="btn" disabled={busy || !subtitlesEnabled || audioTracks.length === 0} onClick={() => void importScripts()}>
            Gắn nhiều file TXT
          </button>
          <button type="button" className="btn" disabled={busy || !subtitlesEnabled} onClick={() => void importScript()}>
            Gắn 1 file TXT
          </button>
          <span className="muted">
            {audioTracks.length} file · {scriptChars ? `${scriptChars} chữ cả tập` : 'Chưa có kịch bản'}
            {missingScripts > 0 ? ` · ${missingScripts} audio chưa có chữ` : ''}
          </span>
        </div>
        <div className="xv-style">
          <label className="field">
            <span>Cỡ chữ</span>
            <input
              type="number"
              min={SLIDESHOW_FONT_MIN}
              max={SLIDESHOW_FONT_MAX}
              value={fontSize}
              disabled={busy || !subtitlesEnabled}
              onChange={(event) => setFontSize(event.target.value)}
            />
            <small className="tts-help">Từ {SLIDESHOW_FONT_MIN} đến {SLIDESHOW_FONT_MAX}. Khung xem trước đổi theo số này.</small>
          </label>
          <label className="field">
            <span>Kiểu chữ</span>
            <select
              value={subStyle.preset}
              disabled={busy || !subtitlesEnabled}
              onChange={(event) => {
                const preset = event.target.value as SlideshowSubPreset
                patchSub({ ...SLIDESHOW_SUB_PRESETS[preset], preset })
              }}
            >
              {(Object.keys(SLIDESHOW_SUB_PRESETS) as SlideshowSubPreset[]).map((key) => (
                <option key={key} value={key}>
                  {SLIDESHOW_SUB_PRESETS[key].label}
                </option>
              ))}
            </select>
            <small className="tts-help">Chọn mẫu có sẵn, rồi chỉnh màu nếu cần.</small>
          </label>
          <label className="field">
            <span>Màu chữ</span>
            <input
              type="color"
              value={subStyle.textColor}
              disabled={busy || !subtitlesEnabled}
              onChange={(event) => patchSub({ textColor: event.target.value.toUpperCase() })}
            />
            <small className="tts-help">Màu phần chữ đọc được.</small>
          </label>
          <label className="field">
            <span>Màu viền chữ</span>
            <input
              type="color"
              value={subStyle.outlineColor}
              disabled={busy || !subtitlesEnabled}
              onChange={(event) => patchSub({ outlineColor: event.target.value.toUpperCase() })}
            />
            <small className="tts-help">Viền giúp chữ nổi trên ảnh sáng hoặc tối.</small>
          </label>
          <label className="field">
            <span>Độ dày viền · {subStyle.outlineWidth}</span>
            <input
              type="range"
              min={1}
              max={100}
              value={subStyle.outlineWidth}
              disabled={busy || !subtitlesEnabled}
              onChange={(event) => patchSub({ outlineWidth: Number(event.target.value) })}
            />
            <small className="tts-help">1 là viền mảnh. 100 là viền rất dày.</small>
          </label>
          <label className="field">
            <span>Màu nền sau chữ</span>
            <input
              type="color"
              value={subStyle.boxColor}
              disabled={busy || !subtitlesEnabled || !subStyle.boxEnabled}
              onChange={(event) => patchSub({ boxColor: event.target.value.toUpperCase() })}
            />
            <small className="tts-help">Chỉ dùng khi bật ô nền.</small>
          </label>
          <label className="field">
            <span>Độ đậm nền · {subStyle.boxOpacity}%</span>
            <input
              type="range"
              min={1}
              max={100}
              value={subStyle.boxOpacity}
              disabled={busy || !subtitlesEnabled || !subStyle.boxEnabled}
              onChange={(event) => patchSub({ boxOpacity: Number(event.target.value) })}
            />
            <small className="tts-help">Cao hơn thì nền che ảnh nhiều hơn.</small>
          </label>
          <label className="field">
            <span>Lề nền · {subStyle.boxPad}</span>
            <input
              type="range"
              min={1}
              max={100}
              value={subStyle.boxPad}
              disabled={busy || !subtitlesEnabled || !subStyle.boxEnabled}
              onChange={(event) => patchSub({ boxPad: Number(event.target.value) })}
            />
            <small className="tts-help">Khoảng trống giữa chữ và mép ô nền.</small>
          </label>
        </div>
        <label className="row">
          <input
            type="checkbox"
            checked={subStyle.boxEnabled}
            disabled={busy || !subtitlesEnabled}
            onChange={(event) => patchSub({ boxEnabled: event.target.checked })}
          />
          Bật ô nền sau chữ
          <small className="tts-help">Tắt thì chỉ còn chữ và viền, ảnh phía sau không bị che.</small>
        </label>
        <div className="row">
          <button type="button" className="btn-primary" disabled={busy || !subtitlesEnabled || !script.trim()} onClick={() => void makePreview()}>
            {busy ? 'Đang tạo xem thử…' : 'Xem thử 10 giây'}
          </button>
          <span className="muted">
            {previewCues.length ? `${previewCues.length} câu đầu · mỗi câu giữ đủ lâu để đọc` : 'Chưa có câu để xem'}
          </span>
        </div>
        <div
          ref={previewStageRef}
          className="stage"
          style={{
            aspectRatio: aspect === '9:16' ? '9 / 16' : aspect === '1:1' ? '1 / 1' : '16 / 9',
            maxHeight: aspect === '9:16' ? 520 : 420,
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
            background: 'linear-gradient(180deg, #243044 0%, #1a2433 55%, #121820 100%)',
          }}
        >
          <p
            style={{
              margin: 0,
              marginBottom: `${previewFrame.height * 0.08 * (previewStageWidth / previewFrame.width)}px`,
              width: '84%',
              color: subStyle.textColor,
              fontWeight: 700,
              fontSize: Math.max(14, Math.round(subtitleFontPx(fontPx, previewFrame.width, previewFrame.height) * (previewStageWidth / previewFrame.width))),
              WebkitTextStroke: `${Math.max(1, subStyle.outlineWidth * (previewStageWidth / previewFrame.width))}px ${subStyle.outlineColor}`,
              paintOrder: 'stroke fill',
              textAlign: 'center',
              lineHeight: 1.25,
              background: subStyle.boxEnabled ? hexToRgba(subStyle.boxColor, subStyle.boxOpacity) : 'transparent',
              padding: subStyle.boxEnabled
                ? `${Math.max(2, subStyle.boxPad * (previewStageWidth / previewFrame.width))}px ${Math.max(6, subStyle.boxPad * 1.4 * (previewStageWidth / previewFrame.width))}px`
                : '2px 4px',
              borderRadius: subStyle.boxEnabled ? 4 : 0,
            }}
          >
            {(previewCues[previewIndex % Math.max(1, previewCues.length)]?.text || 'Chưa có phụ đề')
              .split('\n')
              .map((line, index) => (
                <span key={`${index}-${line}`}>
                  {index > 0 ? <br /> : null}
                  {line}
                </span>
              ))}
          </p>
        </div>
        {previewUrl ? (
          <video
            key={previewUrl.slice(0, 80)}
            controls
            autoPlay
            src={previewUrl}
            style={{ width: '100%', maxHeight: 420, background: '#000' }}
          />
        ) : null}
        <p className="muted">
          Khung trên đổi ngay khi bạn chỉnh cỡ chữ, màu và viền. Bấm «Xem thử 10 giây» để xem đúng bản sẽ xuất: ảnh đầu, audio và phụ đề.
        </p>
      </section>

      <section className="panel stack">
        <strong>4. Video đầu ra</strong>
        <div className="row">
          <label className="field">
            Tỷ lệ khung hình
            <select value={aspect} disabled={busy} onChange={(event) => setAspect(event.target.value as SlideshowAspect)}>
              {(Object.keys(SLIDESHOW_ASPECTS) as SlideshowAspect[]).map((key) => {
                const frame = slideshowFrameSize(key, resolution)
                return (
                  <option key={key} value={key}>
                    {SLIDESHOW_ASPECTS[key].label} · {frame.width}×{frame.height}
                  </option>
                )
              })}
            </select>
          </label>
          <label className="field">
            Chất lượng
            <select
              value={resolution}
              disabled={busy}
              onChange={(event) => setResolution(event.target.value as SlideshowResolution)}
            >
              {(Object.keys(SLIDESHOW_RESOLUTIONS) as SlideshowResolution[]).map((key) => (
                <option key={key} value={key}>
                  {SLIDESHOW_RESOLUTIONS[key].label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Tốc độ phát</span>
            <small className="tts-help">1 là tốc độ gốc. Lớn hơn 1 thì video ngắn hơn. Từ {SLIDESHOW_SPEED_MIN} đến {SLIDESHOW_SPEED_MAX}.</small>
            <input
              type="number"
              min={SLIDESHOW_SPEED_MIN}
              max={SLIDESHOW_SPEED_MAX}
              step="0.05"
              list="slideshow-speed-presets"
              value={speed}
              disabled={busy}
              onChange={(event) => setSpeed(event.target.value)}
            />
            <datalist id="slideshow-speed-presets">
              {SLIDESHOW_SPEEDS.map((value) => (
                <option key={value} value={String(value)} />
              ))}
            </datalist>
          </label>
        </div>
        <p className="muted">
          {size.width}×{size.height} · H.264 + AAC · 30 FPS · crossfade
          {durationMs ? ` · khoảng ${Math.round(durationMs / 1000 / (Number(speed) || 1))}s sau khi đổi tốc độ` : ''}
        </p>
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => void pickOutputFolder()}>
            Chọn thư mục xuất
          </button>
          <span className="muted">{outputDir || 'Chưa chọn — bấm chọn thư mục rồi Xuất sẽ lưu thẳng vào đó.'}</span>
        </div>
        <div className="row">
          <button
            type="button"
            className="btn-primary"
            disabled={busy || exportBlockers.length > 0}
            onClick={() => void exportVideo()}
          >
            {busy ? progress?.detail || 'Đang xuất…' : 'Xuất video MP4'}
          </button>
          {exportBlockers.length > 0 ? <span className="muted">Chưa xuất được: {exportBlockers.join(', ')}.</span> : null}
        </div>
      </section>
    </div>
  )
}
