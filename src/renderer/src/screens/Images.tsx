import { useEffect, useState } from 'react'
import type { ImageAttemptRecord, ImageOutputRecord, JobRecord, ProviderHealth, SceneRecord } from '../../../shared/types'
import { formatWhen } from '../format'

const LOGIN_LABEL: Record<string, string> = {
  logged_in: 'Đã kết nối',
  login_required: 'Chưa kết nối',
  session_expired: 'Mất kết nối',
}

const REASON_LABEL: Record<string, string> = {
  ok: 'sẵn sàng',
  missing_key: 'chưa có API key',
  budget: 'chưa đủ ngân sách',
  unsupported: 'chưa hỗ trợ tác vụ',
  login_required: 'Chưa kết nối',
  session_expired: 'Mất kết nối',
}

export function ImagesScreen() {
  const [scenes, setScenes] = useState<SceneRecord[]>([])
  const [sceneId, setSceneId] = useState('')
  const [chapterId, setChapterId] = useState('')
  const [prompt, setPrompt] = useState('')
  const [outputs, setOutputs] = useState<ImageOutputRecord[]>([])
  const [attempts, setAttempts] = useState<ImageAttemptRecord[]>([])
  const [jobs, setJobs] = useState<JobRecord[]>([])
  const [health, setHealth] = useState<ProviderHealth[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async () => {
    const [sceneResult, imageResult, jobResult, healthResult] = await Promise.all([
      window.asf!.catalog.scenes(),
      window.asf!.images.list(),
      window.asf!.jobs.list(),
      window.asf!.images.health(),
    ])
    if (!sceneResult.ok) return setError(sceneResult.error.message)
    if (!imageResult.ok) return setError(imageResult.error.message)
    if (!jobResult.ok) return setError(jobResult.error.message)
    if (!healthResult.ok) return setError(healthResult.error.message)
    setError(null)
    setScenes(sceneResult.data)
    setSceneId((current) => current || sceneResult.data[0]?.id || '')
    setOutputs(imageResult.data.outputs)
    setAttempts(imageResult.data.attempts)
    setJobs(jobResult.data.filter((job) => job.type === 'image.generate'))
    setHealth(healthResult.data)
  }

  useEffect(() => {
    void load()
  }, [])

  const enqueue = async () => {
    const result = await window.asf!.images.enqueue({
      sceneId,
      prompt,
      chapterId: chapterId.trim() || undefined,
    })
    if (!result.ok) {
      setNotice(null)
      setError(result.error.message)
      return
    }
    setError(null)
    setNotice(
      result.data.deduped
        ? 'Đã có job cùng cảnh và prompt. Không tạo job trùng.'
        : `Đã đưa vào hàng đợi: ${result.data.job.status}.`,
    )
    await load()
  }

  const resume = async (id: string) => {
    const result = await window.asf!.images.resume(id)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    setNotice('Đã bỏ trạng thái chờ. Job sẽ chạy lại nếu điều kiện đủ.')
    await load()
  }

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          OpenAI được gọi trước. Muse chỉ được chuyển tới khi đã Logged In, cấu hình xác nhận hỗ trợ
          tạo ảnh, và còn ngân sách. Bản cấu hình hiện không đánh dấu Muse hỗ trợ tạo ảnh, nên trường
          hợp đó job ở lại hàng đợi.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      {notice ? <div className="notice">{notice}</div> : null}
      <section className="panel stack">
        <strong>Provider Health Check</strong>
        {health.map((item) => (
          <p key={item.provider}>
            {item.provider}: {item.available ? 'sẵn sàng' : (REASON_LABEL[item.reason] ?? item.reason)}
            {item.supports ? '' : ' · chưa hỗ trợ tác vụ'}
            {item.login && item.reason !== item.login ? ` · ${LOGIN_LABEL[item.login] ?? item.login}` : ''}
          </p>
        ))}
      </section>
      {scenes.length === 0 ? (
        <div className="notice">
          <strong>Chưa có cảnh để gắn ảnh.</strong>
          <p>Phân cảnh chưa có form tạo cảnh. Job ảnh chỉ nhận scene_id đã có trong SQLite.</p>
        </div>
      ) : (
        <form
          className="panel stack"
          onSubmit={(event) => {
            event.preventDefault()
            void enqueue()
          }}
        >
          <label className="field">
            <span>Cảnh</span>
            <select value={sceneId} onChange={(event) => setSceneId(event.target.value)}>
              {scenes.map((scene) => (
                <option key={scene.id} value={scene.id}>
                  {scene.title || scene.id}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Chapter id, nếu có</span>
            <input value={chapterId} onChange={(event) => setChapterId(event.target.value)} />
          </label>
          <label className="field">
            <span>Image prompt</span>
            <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} />
          </label>
          <button type="submit" className="btn-primary">
            Xếp job tạo ảnh
          </button>
        </form>
      )}
      <h2 className="section-title">Job ảnh</h2>
      {jobs.length === 0 ? (
        <p className="muted">Chưa có job tạo ảnh.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Trạng thái</th>
                <th>Chờ</th>
                <th>Ghi chú</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id}>
                  <td>{job.status}</td>
                  <td>{job.waitCode ?? '—'}</td>
                  <td>{job.errorMessage ?? '—'}</td>
                  <td>
                    {job.waitCode ? (
                      <button type="button" className="btn" onClick={() => void resume(job.id)}>
                        Chạy lại
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2 className="section-title">Ảnh đã lưu</h2>
      {outputs.length === 0 ? (
        <p className="muted">Chưa có ảnh đạt kiểm tra file.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Provider</th>
                <th>Model</th>
                <th>Chi phí</th>
                <th>Cảnh</th>
                <th>Lúc</th>
              </tr>
            </thead>
            <tbody>
              {outputs.map((item) => (
                <tr key={item.id}>
                  <td>{item.provider}</td>
                  <td>{item.model}</td>
                  <td>
                    {item.actualCost} / ước tính {item.estimatedCost}
                  </td>
                  <td>{item.sceneId}</td>
                  <td>{formatWhen(item.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2 className="section-title">Lịch sử provider</h2>
      {attempts.length === 0 ? (
        <p className="muted">Chưa có lần gọi.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <tbody>
              {attempts.map((item) => (
                <tr key={item.id}>
                  <td>{formatWhen(item.createdAt)}</td>
                  <td>{item.provider}</td>
                  <td>{item.code}</td>
                  <td>{item.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
