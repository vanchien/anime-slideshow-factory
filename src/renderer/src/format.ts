import type { BudgetBucket } from '../../shared/types'

export function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('vi-VN')
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value)
}

export function formatAmount(value: number, unit: BudgetBucket['unit']): string {
  if (unit === 'USD') return formatUsd(value)
  if (unit === 'image') return `${value} ảnh`
  return `${value} tín dụng`
}

export function budgetHeadline(bucket: BudgetBucket): string {
  if (!bucket.configured) return 'Chưa đặt'
  return formatAmount(bucket.remaining, bucket.unit)
}
