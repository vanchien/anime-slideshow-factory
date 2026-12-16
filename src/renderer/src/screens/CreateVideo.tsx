import { useEffect, useState } from 'react'
import type { ProductionDesk, ProjectRecord } from '../../../shared/types'

const STAGE_LABEL: Record<string, string> = {
  SCRIPT_ANALYSIS: 'Đang phân tích kịch bản',
  NARRATION_GENERATION: 'Đang tạo lời kể',
  IMAGE_PLANNING: 'Đang lên kế hoạch ảnh',
  IMAGE_GENERATION: 'Đang tạo ảnh',
  TIMELINE_SYNC: 'Đang khớp thời gian',
  VIDEO_RENDER: 'Đang kết xuất video',
  COMPLETED: 'Hoàn tất',
  FAILED: 'Lỗi',
}

const STATUS_LABEL: Record<string, string> = {
  pending: 'chờ',
  running: 'đang chạy',
  completed: 'xong',
  failed: 'lỗi',
  waiting_user_login: 'chờ đăng nhập',
  waiting_budget: 'chờ ngân sách',
}

export function CreateVideoScreen({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [projectId, setProjectId] = useState('')
  const [episodeTitle, setEpisodeTitle] = useState('Tập 1')
  const [script, setScript] = useState('')
  const [imageCountMode, setImageCountMode] = useState<'auto' | 'manual'>('auto')
  const [imageCount, setImageCount] = useState('100')
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(true)
  const [desk, setDesk] = useState<ProductionDesk | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)

  const loadProjects = async () => {
    const result = await window.asf!.projects.list()
    if (!result.ok) return setError(result.error.message)
    setProjects(result.data)
    if (!projectId && result.data[0]) setProjectId(result.data[0].id)
  }

  const loadDesk = async (id = projectId) => {
    if (!id) {
      setDesk(null)
      return
    }
    const result = await window.asf!.production.get(id)
    if (!result.ok) return setError(result.error.message)
    setError(null)
    setDesk(result.data)
    if (result.data.production) {
      setEpisodeTitle(result.data.production.episodeTitle)
      setScript(result.data.production.japaneseScript)
      setImageCountMode(result.data.production.imageCountMode)
      setImageCount(String(result.data.production.imageCount))
      setSubtitlesEnabled(result.data.production.subtitlesEnabled)
    }
  }

  useEffect(() => {
    void loadProjects()
  }, [])

  useEffect(() => {
    void loadDesk(projectId)
  }, [projectId])

  useEffect(() => {
    if (!projectId) return
    const status = desk?.production?.status
    const polling = status === 'running' || status === 'waiting_user_login' || status === 'waiting_budget'
    if (!polling) return
    const timer = window.setInterval(() => {
      void loadDesk(projectId)
    }, 1200)
    return () => window.clearInterval(timer)
  }, [projectId, desk?.production?.status])

  const continueAfterLogin = async () => {
    if (!projectId) return
    setBusy(true)
    setError(null)
    const result = await window.asf!.production.continueAfterLogin(projectId)
    setBusy(false)
    if (!result.ok) return setError(result.error.message)
    setNote(result.data.production.message)
    await loadDesk(projectId)
  }

  const payload = () => ({
    projectId,
    episodeTitle,
    japaneseScript: script,
    narratorProfileId: desk?.narrator?.id ?? null,
    imageCount: imageCountMode === 'auto' ? (desk?.estimatedImages ?? (Number(imageCount) || 100)) : Number(imageCount),
    imageCountMode,
    subtitlesEnabled,
    subtitleStyle: 'cinematic_bold' as const,
  })

  const save = async () => {
    if (!projectId) return setError('Hãy tạo hoặc chọn một dự án trước.')
    setBusy(true)
    const result = await window.asf!.production.save(payload())
    setBusy(false)
    if (!result.ok) return setError(result.error.message)
    setNote('Đã lưu bản nháp video.')
    await loadDesk(projectId)
  }

  const start = async () => {
    if (!projectId) return setError('Hãy tạo hoặc chọn một dự án trước.')
    setBusy(true)
    setError(null)
    const saved = await window.asf!.production.save(payload())
    if (!saved.ok) {
      setBusy(false)
      return setError(saved.error.message)
    }
    const result = await window.asf!.production.start(projectId)
    setBusy(false)
    if (!result.ok) return setError(result.error.message)
    if (result.data.blockers.length > 0) {
      setNote(result.data.blockers.join(' '))
    } else {
      setNote(result.data.production.message || 'Đang chạy pipeline…')
    }
    await loadDesk(projectId)
  }

  const exportScript = async () => {
    if (!script.trim()) return setError('Chưa có kịch bản để xuất.')
    setBusy(true)
    setError(null)
    const result = await window.asf!.production.exportScript({
      projectId: projectId || undefined,
      episodeTitle,
      japaneseScript: script,
    })
    setBusy(false)
    if (!result.ok) return setError(result.error.message)
    setNote(`Đã xuất kịch bản: ${result.data.filePath}`)
  }

  const startAudio = async () => {
    if (!projectId) return setError('Hãy tạo hoặc chọn một dự án trước.')
    setBusy(true)
    setError(null)
    const saved = await window.asf!.production.save(payload())
    if (!saved.ok) {
      setBusy(false)
      return setError(saved.error.message)
    }
    const result = await window.asf!.production.startAudio(projectId)
    setBusy(false)
    if (!result.ok) return setError(result.error.message)
    if (result.data.blockers.length > 0) {
      setNote(result.data.blockers.join(' '))
    } else {
      setNote(result.data.production.message || 'Đang tạo giọng đọc và xuất audio…')
    }
    await loadDesk(projectId)
  }

  const listen = async () => {
    const path = desk?.narrator?.previewPath
    if (!path) return
    const result = await window.asf!.voiceStudio.preview({ filePath: path })
    if (!result.ok) return setNote(result.error.message)
    setPreview(result.data.base64 ? `data:audio/wav;base64,${result.data.base64}` : null)
  }

  const chars = Array.from(script).length
  const production = desk?.production
  const running = production?.status === 'running'
  const waiting =
    production?.status === 'waiting_user_login' || production?.status === 'waiting_budget' || Boolean(desk?.canContinue)
  const audioSec = production?.audioDurationMs ? Math.round(production.audioDurationMs / 1000) : 0
  const stages = desk?.stageProgress

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          Dán kịch bản tiếng Nhật → chọn giọng kể riêng → xuất file audio lời kể, hoặc tiếp tục tạo minh họa
          + phụ đề và xuất MP4.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      {note ? <p>{note}</p> : null}

      <section className="panel stack">
        <strong>Dự án</strong>
        <div className="row">
          <label className="field">
            Chọn dự án
            <select value={projectId} onChange={(event) => setProjectId(event.target.value)} disabled={running}>
              <option value="">Chưa chọn</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Tên tập
            <input
              value={episodeTitle}
              onChange={(event) => setEpisodeTitle(event.target.value)}
              disabled={running}
            />
          </label>
        </div>
        {projects.length === 0 ? <p className="muted">Chưa có dự án. Mở mục Dự án để tạo một cái.</p> : null}
      </section>

      <section className="panel stack">
        <strong>Kịch bản tiếng Nhật</strong>
        <textarea
          value={script}
          onChange={(event) => setScript(event.target.value)}
          rows={14}
          placeholder="Dán toàn bộ kịch bản tiếng Nhật vào đây…"
          disabled={running}
        />
        <div className="row">
          <label className="btn">
            Nhập file TXT
            <input
              type="file"
              accept=".txt,text/plain"
              hidden
              disabled={running}
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (!file) return
                void file.text().then((text) => setScript(text))
              }}
            />
          </label>
          <button type="button" className="btn" disabled={busy || running || !script.trim()} onClick={() => void exportScript()}>
            Xuất kịch bản TXT
          </button>
          <button type="button" className="btn" disabled={busy || running} onClick={() => void save()}>
            Lưu kịch bản
          </button>
          <span className="muted">
            {chars} ký tự · ước lượng khoảng {desk?.estimatedMinutes ?? Math.max(0, Math.round(chars / 300))} phút nghe
          </span>
        </div>
      </section>

      <section className="panel stack">
        <strong>Người kể</strong>
        {desk?.narrator ? (
          <>
            <p>
              {desk.narrator.name}
              {desk.narrator.ready ? ' · sẵn sàng' : ' · chưa dùng được'}
            </p>
            <p className="muted">{desk.narrator.detail}</p>
            <div className="row">
              <button type="button" className="btn" disabled={!desk.narrator.previewPath || running} onClick={() => void listen()}>
                Nghe thử
              </button>
              <button type="button" className="btn" onClick={onOpenSettings}>
                Mở Cài đặt → Người kể
              </button>
            </div>
            {preview ? <audio controls src={preview} /> : null}
          </>
        ) : (
          <p className="muted">
            Chưa xác nhận giọng mặc định. Mở Cài đặt → Người kể, tạo bản nghe thử rồi chọn giọng mặc định.
          </p>
        )}
      </section>

      <section className="panel stack">
        <strong>Xuất audio lời kể</strong>
        <p className="muted">
          Dùng giọng mặc định đã chọn ở Cài đặt → Người kể. Tách kịch bản thành đoạn, tạo VOICEVOX, ghép thành
          một file WAV/MP3 — không cần tạo ảnh hay video.
        </p>
        {desk && desk.audioBlockers.length > 0 ? (
          <ul>
            {desk.audioBlockers.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          <p className="muted">Đủ điều kiện xuất audio với giọng hiện tại.</p>
        )}
        {production?.outputPath && /\.(wav|mp3)$/i.test(production.outputPath) ? (
          <p>Audio: {production.outputPath}</p>
        ) : null}
        <div className="row">
          <button
            type="button"
            className="btn-primary"
            disabled={busy || running || !projectId || (desk?.audioBlockers.length ?? 0) > 0}
            onClick={() => void startAudio()}
          >
            {running && production?.stage === 'NARRATION_GENERATION' ? 'Đang tạo audio…' : 'Tạo & xuất audio'}
          </button>
        </div>
      </section>

      <section className="panel stack">
        <strong>Số ảnh minh họa</strong>
        <p className="muted">
          Tự động: khoảng 12 giây mỗi ảnh khi video ngắn, 15 giây khi từ 1 giờ, 18 giây khi từ 2 giờ, tối đa 480 ảnh. Hình đổi đều và khớp lời kể với phụ đề.
        </p>
        <label className="row">
          <input
            type="checkbox"
            checked={imageCountMode === 'auto'}
            disabled={running}
            onChange={(event) => setImageCountMode(event.target.checked ? 'auto' : 'manual')}
          />
          Tự động (mặc định)
        </label>
        <label className="field">
          Số ảnh
          <input
            value={imageCountMode === 'auto' ? String(desk?.estimatedImages ?? imageCount) : imageCount}
            onChange={(event) => {
              setImageCountMode('manual')
              setImageCount(event.target.value)
            }}
            disabled={running || imageCountMode === 'auto'}
          />
        </label>
        <p className="muted">
          Dự kiến: {desk?.estimatedImages ?? 100} ảnh
          {audioSec > 0 ? ` · audio ${audioSec}s` : ''}
          {production?.totalScenes ? ` · ${production.totalScenes} cảnh` : ''}
        </p>
      </section>

      <section className="panel stack">
        <strong>Phụ đề tiếng Nhật</strong>
        <label className="row">
          <input
            type="checkbox"
            checked={subtitlesEnabled}
            disabled={running}
            onChange={(event) => setSubtitlesEnabled(event.target.checked)}
          />
          Bật phụ đề và đốt vào video (mặc định bật)
        </label>
        <p className="muted">
          Kiểu Cinematic Bold: font CJK đậm (Noto/Yu Gothic), chữ trắng cỡ lớn, nhấn vàng, viền đen dày, mép dưới an toàn,
          tối đa 2 dòng. Thời gian phụ đề lấy từ audio thật, không ước bằng số chữ.
        </p>
        <div className="stage">
          <span className="stage-face">vùng mặt</span>
          <p className="stage-caption" style={{ fontWeight: 700, textShadow: '0 0 2px #000, 0 2px 4px #000', color: '#fff' }}>
            <span style={{ color: '#FFD54A' }}>雨が降る。</span>
            {' '}
            葵は傘を差す。
          </p>
        </div>
      </section>

      <section className="panel stack">
        <strong>Tạo video</strong>
        {desk && desk.blockers.length > 0 ? (
          <ul>
            {desk.blockers.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          <p className="muted">Đã đủ bản nháp để kiểm tra điều kiện tạo.</p>
        )}
        {production &&
        (production.status === 'running' ||
          production.status === 'waiting_user_login' ||
          production.status === 'waiting_budget' ||
          production.status === 'completed' ||
          production.status === 'failed') ? (
          <div className="stack">
            <p>
              {production.status === 'waiting_user_login'
                ? 'Đang chờ đăng nhập Muse'
                : production.status === 'waiting_budget'
                  ? 'Đang chờ cấu hình ngân sách'
                  : STAGE_LABEL[production.stage ?? ''] ?? production.stage ?? production.status}
              {production.status === 'running' ? ` · ${production.progress}%` : ''}
            </p>
            <p className="muted">{production.message}</p>
            {stages ? (
              <ul className="muted">
                <li>Kịch bản: {STATUS_LABEL[stages.script] ?? stages.script}</li>
                <li>Lời kể: {STATUS_LABEL[stages.narration] ?? stages.narration}</li>
                <li>
                  Tạo ảnh: {stages.images.done}/{stages.images.total} ({STATUS_LABEL[stages.images.status] ?? stages.images.status})
                </li>
                <li>Thời gian: {STATUS_LABEL[stages.timeline] ?? stages.timeline}</li>
                <li>Kết xuất video: {STATUS_LABEL[stages.render] ?? stages.render}</li>
              </ul>
            ) : (
              <p className="muted">
                Cảnh {production.completedScenes}/{production.totalScenes}
                {audioSec ? ` · audio ${audioSec}s` : ''}
              </p>
            )}
            {production.outputPath ? (
              <p>
                {/\.(wav|mp3)$/i.test(production.outputPath) ? 'Audio' : 'MP4'}: {production.outputPath}
              </p>
            ) : null}
          </div>
        ) : null}
        <div className="row">
          <button type="button" className="btn-primary" disabled={busy || running || !projectId} onClick={() => void start()}>
            {running ? 'Đang tạo…' : 'Tạo video'}
          </button>
          {waiting ? (
            <button type="button" className="btn" disabled={busy || running} onClick={() => void continueAfterLogin()}>
              Tiếp tục sau khi đăng nhập
            </button>
          ) : null}
        </div>
      </section>
    </div>
  )
}
