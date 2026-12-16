import { useEffect, useState } from 'react'
import type { JobRecord } from '../../../shared/types'
import { formatWhen } from '../format'

const STATUS: Record<JobRecord['status'], string> = {
  queued: 'Đang chờ',
  running: 'Đang chạy',
  succeeded: 'Xong',
  failed: 'Lỗi',
  cancelled: 'Đã hủy',
}

function tagClass(status: JobRecord['status']): string {
  if (status === 'succeeded') return 'tag ok'
  if (status === 'failed') return 'tag bad'
  if (status === 'running' || status === 'queued') return 'tag run'
  return 'tag'
}

export function JobsScreen({ onChanged }: { onChanged: () => void }) {
  const [jobs, setJobs] = useState<JobRecord[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [watching, setWatching] = useState(false)

  const refresh = async () => {
    const result = await window.asf!.jobs.list()
    if (!result.ok) {
      setError(result.error.message)
      return []
    }
    setError(null)
    setJobs(result.data)
    return result.data
  }

  useEffect(() => {
    void refresh()
  }, [])

  useEffect(() => {
    if (!watching) return
    const timer = setInterval(() => {
      void refresh().then((rows) => {
        const active = rows.some((job) => job.status === 'queued' || job.status === 'running')
        if (!active) {
          setWatching(false)
          setBusy(false)
          onChanged()
        }
      })
    }, 700)
    return () => clearInterval(timer)
  }, [watching, onChanged])

  const enqueue = async () => {
    setBusy(true)
    const result = await window.asf!.jobs.enqueueHealthcheck()
    if (!result.ok) {
      setBusy(false)
      setError(result.error.message)
      return
    }
    setSelectedId(result.data.id)
    setWatching(true)
    await refresh()
  }

  const cancel = async (id: string) => {
    const result = await window.asf!.jobs.cancel(id)
    if (!result.ok) {
      setError(result.error.message)
      return
    }
    await refresh()
    onChanged()
  }

  const selected = jobs.find((job) => job.id === selectedId) ?? jobs[0] ?? null

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          Hàng đợi chạy kiểm tra môi trường và job tạo ảnh. Job tạo ảnh chỉ thành công khi file ảnh
          được tải về và đúng định dạng. Hết ngân sách hoặc Muse chưa đủ điều kiện thì job ở lại trạng
          thái chờ, không bị đánh dấu là đã tạo ảnh.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      <div className="row">
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void enqueue()}>
          {busy ? 'Đang kiểm tra môi trường…' : 'Chạy kiểm tra môi trường'}
        </button>
      </div>
      <div className="split">
        <div className="list">
          {jobs.length === 0 ? <p className="muted">Hàng đợi trống.</p> : null}
          {jobs.map((job) => (
            <button
              key={job.id}
              type="button"
              aria-pressed={selected?.id === job.id}
              onClick={() => setSelectedId(job.id)}
            >
              <span className={tagClass(job.status)}>{STATUS[job.status]}</span> {job.type}
              <small>{formatWhen(job.createdAt)}</small>
            </button>
          ))}
        </div>
        <div className="panel stack">
          {selected ? (
            <>
              <div className="row">
                <strong>{selected.type}</strong>
                <span className={tagClass(selected.status)}>{STATUS[selected.status]}</span>
                {selected.status === 'queued' ? (
                  <button type="button" className="btn-danger" onClick={() => void cancel(selected.id)}>
                    Hủy việc này
                  </button>
                ) : null}
              </div>
              {selected.errorMessage ? <p>{selected.errorMessage}</p> : null}
              {selected.result ? (
                <div>
                  <p>
                    {selected.result.readyForRender
                      ? 'FFmpeg, FFprobe và Python chạy được.'
                      : 'Chưa đủ FFmpeg, FFprobe hoặc Python.'}
                  </p>
                  {selected.result.checks.map((check) => (
                    <div className="check" key={check.name}>
                      <span>{check.name}</span>
                      <span className={check.ok ? 'tag ok' : 'tag bad'}>{check.ok ? 'Đạt' : 'Chưa đạt'}</span>
                      <span>{check.output}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="muted">Chưa có kết quả.</p>
              )}
            </>
          ) : (
            <p className="muted">Chọn một job để xem kết quả.</p>
          )}
        </div>
      </div>
    </div>
  )
}
