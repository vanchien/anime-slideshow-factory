import { useEffect, useState } from 'react'
import type { DashboardSnapshot, QaItem } from '../../../shared/types'
import { budgetHeadline, formatAmount, formatWhen } from '../format'
const STATUS: Record<string, string> = {
  queued: 'Đang chờ',
  running: 'Đang chạy',
  succeeded: 'Xong',
  failed: 'Lỗi',
  cancelled: 'Đã hủy',
}

export function DashboardScreen({
  revision,
  onOpen,
}: {
  revision: number
  onOpen: (view: 'projects' | 'create' | 'settings') => void
}) {
  const [data, setData] = useState<DashboardSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [qa, setQa] = useState<QaItem[] | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let ignore = false
    void window.asf?.dashboard.get().then((result) => {
      if (ignore) return
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setError(null)
      setData(result.data)
    })
    return () => {
      ignore = true
    }
  }, [revision])

  async function runDemo() {
    if (!window.asf) return
    setBusy(true)
    const result = await window.asf.maintenance.demo()
    setBusy(false)
    setNote(result.ok ? result.data.message : result.error.message)
  }

  async function runBackup() {
    if (!window.asf) return
    setBusy(true)
    const result = await window.asf.maintenance.backup()
    setBusy(false)
    setNote(result.ok ? `Đã sao lưu: ${result.data.file}` : result.error.message)
  }

  async function runQa() {
    if (!window.asf) return
    setBusy(true)
    const result = await window.asf.maintenance.qa()
    setBusy(false)
    if (!result.ok) {
      setNote(result.error.message)
      return
    }
    setQa(result.data)
    const failed = result.data.filter((item) => item.status === 'fail').length
    setNote(failed === 0 ? '14 hạng mục đều đạt.' : `${failed} hạng mục không đạt. Xem chi tiết trong bảng.`)
  }

  if (!data) return <p className="muted">{error ?? 'Đang đọc số liệu…'}</p>

  const counts = [
    ['Tổng số project', String(data.counts.projects)],
    ['Tổng số tập', String(data.counts.episodes)],
    ['Tổng số cảnh', String(data.counts.scenes)],
    ['Số ảnh đã tạo', String(data.counts.images)],
    ['Số job đang chạy', String(data.counts.runningJobs)],
    ['Số video đã render', String(data.counts.videos)],
  ]

  return (
    <div className="stack">
      {error ? <div className="banner">{error}</div> : null}
      <div className="page-head">
        <p>
          Số liệu đọc từ SQLite. Ảnh tăng khi một job tạo ảnh lưu được file hợp lệ. Biên kịch, Nhân vật và Phân cảnh đã lưu series, nhân vật và cảnh. Giọng đọc dùng
          VOICEVOX local. Video render dùng FFmpeg đã cài trên máy. Demo tạo ảnh và WAV mẫu tại máy.
        </p>
      </div>
      <div className="stats">
        {counts.map(([label, value]) => (
          <article className="stat" key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
          </article>
        ))}
        <article className="stat">
          <span>Ngân sách OpenAI</span>
          <strong>{budgetHeadline(data.openai)}</strong>
          <small>
            {data.openai.configured
              ? `Còn lại · đã dùng ${formatAmount(data.openai.spent, 'USD')} / ${formatAmount(data.openai.cap, 'USD')}`
              : 'Hạn mức tháng chưa đặt. Job tạo ảnh sẽ được giữ trong hàng đợi.'}
          </small>
        </article>
        <article className="stat">
          <span>Ngân sách Muse AI</span>
          <strong>{budgetHeadline(data.muse)}</strong>
          <small>
            {data.muse.configured
              ? `Còn lại · đã dùng ${formatAmount(data.muse.spent, 'credit')} / ${formatAmount(data.muse.cap, 'credit')}`
              : 'Hạn mức chưa đặt. Chưa có phiên Muse.'}
          </small>
        </article>
      </div>
      <div className="row">
        <button type="button" className="btn-primary" onClick={() => onOpen('projects')}>
          Mở dự án
        </button>
        <button type="button" className="btn" onClick={() => onOpen('create')}>
          Mở tạo video
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void runDemo()}>
          Tạo demo
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void runBackup()}>
          Sao lưu database
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void runQa()}>
          Chạy kiểm tra
        </button>
      </div>
      {note ? <p>{note}</p> : null}
      {qa ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Hạng mục</th>
                <th>Kết quả</th>
                <th>Chi tiết</th>
              </tr>
            </thead>
            <tbody>
              {qa.map((item) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td>{item.status === 'pass' ? 'Đạt' : 'Không đạt'}</td>
                  <td>{item.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <h2 className="section-title">Job gần đây</h2>
      {data.recentJobs.length === 0 ? (
        <p className="muted">Chưa có job.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Loại</th>
                <th>Trạng thái</th>
                <th>Thời điểm</th>
                <th>Ghi chú</th>
              </tr>
            </thead>
            <tbody>
              {data.recentJobs.map((job) => (
                <tr key={job.id}>
                  <td>{job.type}</td>
                  <td>{STATUS[job.status] ?? job.status}</td>
                  <td>{formatWhen(job.createdAt)}</td>
                  <td>{job.errorMessage ?? (job.result?.readyForRender ? 'Công cụ render sẵn sàng' : '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2 className="section-title">Log gần đây</h2>
      <div className="table-wrap">
        <table>
          <tbody>
            {data.recentLogs.map((entry) => (
              <tr key={entry.id}>
                <td>{formatWhen(entry.createdAt)}</td>
                <td>{entry.scope}</td>
                <td>{entry.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
