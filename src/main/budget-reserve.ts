import { randomUUID } from 'node:crypto'
import type { AppDatabase } from './db'

export interface ReserveRequest {
  jobId: string
  provider: 'openai' | 'muse'
  amount: number
  unit: 'USD' | 'credit'
  monthStart: string
  providerCap: number
  totalCapUsd: number
  imageCap: number
  museCreditUsd: number
  warningRatio: number
}

export type ReserveDecision =
  | { ok: true; reservationId: string; warning: boolean }
  | { ok: false; waitCode: 'provider_budget' | 'total_budget' | 'image_cap' | 'budget_unconfigured'; message: string }

function cents(value: number): number {
  return Math.round(value * 100)
}

function monthSum(db: AppDatabase, provider: 'openai' | 'muse', monthStart: string, held: boolean): number {
  const ledger = db.get<{ total: number }>(
    `SELECT COALESCE(SUM(CASE direction
        WHEN 'debit' THEN amount
        WHEN 'credit' THEN -amount
        ELSE 0 END), 0) AS total
     FROM budget_ledger
     WHERE provider = ? AND created_at >= ?`,
    provider,
    monthStart,
  )
  if (!held) return Number(ledger?.total ?? 0)
  const reserved = db.get<{ total: number }>(
    `SELECT COALESCE(SUM(amount), 0) AS total
     FROM budget_reservations
     WHERE provider = ? AND status = 'held' AND created_at >= ?`,
    provider,
    monthStart,
  )
  return Number(ledger?.total ?? 0) + Number(reserved?.total ?? 0)
}

function decideBudget(db: AppDatabase, request: ReserveRequest): ReserveDecision | { ok: true; warning: boolean } {
  if (request.providerCap <= 0 || request.imageCap <= 0 || request.amount <= 0) {
    return {
      ok: false,
      waitCode: 'budget_unconfigured',
      message: 'Hạn mức provider, hạn mức ảnh hoặc đơn giá chưa được đặt. Job được giữ trong hàng đợi.',
    }
  }
  const providerUsed = monthSum(db, request.provider, request.monthStart, true)
  if (cents(providerUsed + request.amount) > cents(request.providerCap)) {
    return {
      ok: false,
      waitCode: 'provider_budget',
      message: 'Ngân sách tháng của provider không đủ cho ảnh này. Job được giữ trong hàng đợi.',
    }
  }
  const openaiUsd = monthSum(db, 'openai', request.monthStart, true)
  const museCredits = monthSum(db, 'muse', request.monthStart, true)
  const addingUsd = request.provider === 'openai' ? request.amount : request.amount * request.museCreditUsd
  const totalUsd = openaiUsd + museCredits * request.museCreditUsd + addingUsd
  if (request.totalCapUsd > 0 && cents(totalUsd) > cents(request.totalCapUsd)) {
    return {
      ok: false,
      waitCode: 'total_budget',
      message: 'Tổng ngân sách tháng đã chạm hạn mức. Job được giữ trong hàng đợi.',
    }
  }
  const images = db.get<{ total: number }>("SELECT COUNT(*) AS total FROM assets WHERE kind = 'image'")
  const heldImages = db.get<{ total: number }>(
    "SELECT COUNT(*) AS total FROM budget_reservations WHERE status = 'held'",
  )
  if (Number(images?.total ?? 0) + Number(heldImages?.total ?? 0) + 1 > request.imageCap) {
    return {
      ok: false,
      waitCode: 'image_cap',
      message: 'Đã chạm số ảnh tối đa. Job được giữ trong hàng đợi.',
    }
  }
  const warning =
    request.warningRatio > 0 &&
    cents(providerUsed + request.amount) >= cents(request.providerCap * request.warningRatio)
  return { ok: true, warning }
}

export function assessBudget(db: AppDatabase, request: ReserveRequest): { ok: boolean } {
  const decision = decideBudget(db, request)
  return { ok: decision.ok }
}

export function reserveBudget(db: AppDatabase, request: ReserveRequest): ReserveDecision {
  return db.transaction(() => {
    const decision = decideBudget(db, request)
    if (!decision.ok) return decision
    const reservationId = `rsv_${randomUUID()}`
    db.run(
      `INSERT INTO budget_reservations (id, job_id, provider, amount, unit, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'held', ?)`,
      reservationId,
      request.jobId,
      request.provider,
      request.amount,
      request.unit,
      new Date().toISOString(),
    )
    return { ok: true as const, reservationId, warning: decision.warning }
  })
}

export function commitReservation(db: AppDatabase, reservationId: string, actualAmount: number, reason: string): void {
  db.transaction(() => {
    const row = db.get<{
      job_id: string
      provider: 'openai' | 'muse'
      unit: string
      status: string
    }>('SELECT job_id, provider, unit, status FROM budget_reservations WHERE id = ?', reservationId)
    if (!row || row.status !== 'held') return
    const now = new Date().toISOString()
    db.run(
      `UPDATE budget_reservations SET status = 'committed', amount = ? WHERE id = ? AND status = 'held'`,
      actualAmount,
      reservationId,
    )
    db.run(
      `INSERT INTO budget_ledger (id, provider, direction, amount, unit, reason, job_id, created_at)
       VALUES (?, ?, 'debit', ?, ?, ?, ?, ?)`,
      `led_${randomUUID()}`,
      row.provider,
      actualAmount,
      row.unit,
      reason,
      row.job_id,
      now,
    )
  })
}

export function releaseReservation(db: AppDatabase, reservationId: string): void {
  db.run(
    `UPDATE budget_reservations SET status = 'released' WHERE id = ? AND status = 'held'`,
    reservationId,
  )
}

export function releaseJobReservations(db: AppDatabase, jobId: string): void {
  db.run(
    `UPDATE budget_reservations SET status = 'released' WHERE job_id = ? AND status = 'held'`,
    jobId,
  )
}
