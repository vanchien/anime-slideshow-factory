import type { BudgetBucket, BudgetProvider, LedgerEntry } from '../shared/types'
import type { AppDatabase } from './db'

interface LedgerRow {
  id: string
  provider: BudgetProvider
  direction: 'debit' | 'credit'
  amount: number
  unit: string
  reason: string
  job_id: string | null
  created_at: string
}

export function currentMonthStart(now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
}

export function spentFor(db: AppDatabase, provider: BudgetProvider, since?: string): number {
  const row = db.get<{ spent: number }>(
    since
      ? `SELECT COALESCE(SUM(CASE direction
        WHEN 'debit' THEN amount
        WHEN 'credit' THEN -amount
        ELSE 0 END), 0) AS spent
       FROM budget_ledger WHERE provider = ? AND created_at >= ?`
      : `SELECT COALESCE(SUM(CASE direction
        WHEN 'debit' THEN amount
        WHEN 'credit' THEN -amount
        ELSE 0 END), 0) AS spent
       FROM budget_ledger WHERE provider = ?`,
    ...(since ? [provider, since] : [provider]),
  )
  return roundMoney(row?.spent ?? 0)
}

export function listLedger(db: AppDatabase, limit = 50): LedgerEntry[] {
  const size = Math.min(Math.max(limit, 1), 100)
  const rows = db.all<LedgerRow>(
    `SELECT id, provider, direction, amount, unit, reason, job_id, created_at
     FROM budget_ledger ORDER BY created_at DESC LIMIT ?`,
    size,
  )
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    direction: row.direction,
    amount: row.amount,
    unit: row.unit,
    reason: row.reason,
    jobId: row.job_id,
    createdAt: row.created_at,
  }))
}

export function budgetBucket(input: {
  provider: BudgetBucket['provider']
  unit: BudgetBucket['unit']
  cap: number
  spent: number
  warningRatio?: number
}): BudgetBucket {
  const cap = roundMoney(input.cap)
  const spent = roundMoney(input.spent)
  return {
    provider: input.provider,
    unit: input.unit,
    cap,
    spent,
    remaining: roundMoney(Math.max(0, cap - spent)),
    configured: cap > 0,
    warning: cap > 0 && (input.warningRatio ?? 0) > 0 && spent / cap >= (input.warningRatio ?? 0),
  }
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100
}
