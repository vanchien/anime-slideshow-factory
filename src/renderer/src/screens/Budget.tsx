import { useEffect, useState } from 'react'
import type { BudgetBucket, LedgerEntry } from '../../../shared/types'
import { formatAmount, formatWhen } from '../format'

export function BudgetScreen({ onChanged }: { onChanged: () => void }) {
  const [openai, setOpenai] = useState('0')
  const [muse, setMuse] = useState('0')
  const [total, setTotal] = useState('0')
  const [images, setImages] = useState('0')
  const [openaiBucket, setOpenaiBucket] = useState<BudgetBucket | null>(null)
  const [museBucket, setMuseBucket] = useState<BudgetBucket | null>(null)
  const [imageSpent, setImageSpent] = useState(0)
  const [ledger, setLedger] = useState<LedgerEntry[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  const load = async () => {
    const [settingsResult, dashboardResult, ledgerResult] = await Promise.all([
      window.asf!.settings.get(),
      window.asf!.dashboard.get(),
      window.asf!.budget.ledger(),
    ])
    if (!settingsResult.ok) return setError(settingsResult.error.message)
    if (!dashboardResult.ok) return setError(dashboardResult.error.message)
    if (!ledgerResult.ok) return setError(ledgerResult.error.message)
    setError(null)
    setOpenai(String(settingsResult.data.settings.openaiMonthlyCapUsd))
    setMuse(String(settingsResult.data.settings.museMonthlyCapCredits))
    setTotal(String(settingsResult.data.settings.totalMonthlyCapUsd))
    setImages(String(settingsResult.data.settings.globalImageCap))
    setOpenaiBucket(dashboardResult.data.openai)
    setMuseBucket(dashboardResult.data.muse)
    setImageSpent(dashboardResult.data.counts.images)
    setLedger(ledgerResult.data)
  }

  useEffect(() => {
    void load()
  }, [])

  const save = async () => {
    const openaiMonthlyCapUsd = Number(openai)
    const museMonthlyCapCredits = Number(muse)
    const totalMonthlyCapUsd = Number(total)
    const globalImageCap = Number(images)
    const result = await window.asf!.settings.update({
      openaiMonthlyCapUsd,
      museMonthlyCapCredits,
      totalMonthlyCapUsd,
      globalImageCap,
    })
    if (!result.ok) {
      setSaved(null)
      setError(result.error.message)
      return
    }
    setSaved('Đã lưu hạn mức vào SQLite.')
    onChanged()
    await load()
  }

  return (
    <div className="stack">
      <div className="page-head">
        <p>
          Hạn mức tính theo tháng cho tiền và tín dụng. 0 nghĩa là chưa cho provider hoặc số ảnh đó
          được dùng. Tổng ngân sách 0 nghĩa là chưa đặt trần USD chung. Khoản đang giữ cũng bị tính
          vào hạn mức để nhiều worker không cùng vượt ngân sách. Chạm hạn mức thì job ở lại hàng đợi.
        </p>
      </div>
      {error ? <div className="banner">{error}</div> : null}
      {saved ? <div className="notice">{saved}</div> : null}
      <div className="stats">
        <BucketStat label="OpenAI còn lại" bucket={openaiBucket} />
        <BucketStat label="Muse còn lại" bucket={museBucket} />
        <article className="stat">
          <span>Ảnh đã tạo / hạn mức</span>
          <strong>
            {imageSpent}/{images || '0'}
          </strong>
          <small>{Number(images) > 0 ? 'Hạn mức ảnh toàn hệ thống' : 'Hạn mức ảnh chưa đặt'}</small>
        </article>
      </div>
      <form
        className="panel grid-2"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <label className="field">
          <span>Hạn mức OpenAI (USD / tháng)</span>
          <input value={openai} onChange={(event) => setOpenai(event.target.value)} inputMode="decimal" />
        </label>
        <label className="field">
          <span>Hạn mức Muse (tín dụng / tháng)</span>
          <input value={muse} onChange={(event) => setMuse(event.target.value)} inputMode="decimal" />
        </label>
        <label className="field">
          <span>Tổng ngân sách tháng (USD, 0 = chưa đặt)</span>
          <input value={total} onChange={(event) => setTotal(event.target.value)} inputMode="decimal" />
        </label>
        <label className="field">
          <span>Số ảnh tối đa</span>
          <input value={images} onChange={(event) => setImages(event.target.value)} inputMode="decimal" />
        </label>
        <div className="row" style={{ alignItems: 'end' }}>
          <button type="submit" className="btn-primary">
            Lưu hạn mức
          </button>
        </div>
      </form>
      <h2 className="section-title">Sổ sử dụng</h2>
      {ledger.length === 0 ? (
        <p className="muted">Chưa có giao dịch.</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Thời điểm</th>
                <th>Provider</th>
                <th>Chiều</th>
                <th>Số lượng</th>
                <th>Lý do</th>
              </tr>
            </thead>
            <tbody>
              {ledger.map((entry) => (
                <tr key={entry.id}>
                  <td>{formatWhen(entry.createdAt)}</td>
                  <td>{entry.provider}</td>
                  <td>{entry.direction}</td>
                  <td>
                    {entry.amount} {entry.unit}
                  </td>
                  <td>{entry.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function BucketStat({ label, bucket }: { label: string; bucket: BudgetBucket | null }) {
  return (
    <article className="stat">
      <span>{label}</span>
      <strong>{bucket ? (bucket.configured ? formatAmount(bucket.remaining, bucket.unit) : 'Chưa đặt') : '…'}</strong>
      <small>
        {bucket?.configured
          ? `Đã dùng trong tháng ${formatAmount(bucket.spent, bucket.unit)} / ${formatAmount(bucket.cap, bucket.unit)}${bucket.warning ? ' · mức cảnh báo' : ''}`
          : 'Nhập hạn mức rồi lưu'}
      </small>
    </article>
  )
}
