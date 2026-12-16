import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { redactText, redactValue } from '../shared/redact'
import type { LogRecord } from '../shared/types'
import type { AppDatabase } from './db'

export interface Logger {
  info(scope: string, message: string, fields?: Record<string, unknown>): void
  warn(scope: string, message: string, fields?: Record<string, unknown>): void
  error(scope: string, message: string, fields?: Record<string, unknown>): void
  list(limit?: number): LogRecord[]
}

function stamp(): string {
  return new Date().toISOString()
}

export function createLogger(db: AppDatabase, filePath: string): Logger {
  mkdirSync(dirname(filePath), { recursive: true })

  const write = (
    level: LogRecord['level'],
    scope: string,
    message: string,
    fields?: Record<string, unknown>,
  ) => {
    const safeMessage = redactText(
      fields ? `${message} ${JSON.stringify(redactValue(fields))}` : message,
    )
    const createdAt = stamp()
    try {
      db.run(
        'INSERT INTO logs (level, scope, message, created_at) VALUES (?, ?, ?, ?)',
        level,
        scope,
        safeMessage,
        createdAt,
      )
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown'
      console.error(`[logs] sqlite write failed: ${redactText(reason)}`)
    }
    try {
      appendFileSync(
        filePath,
        `${JSON.stringify({ level, scope, message: safeMessage, createdAt })}\n`,
        'utf8',
      )
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown'
      console.error(`[logs] file write failed: ${redactText(reason)}`)
    }
  }

  return {
    info: (scope, message, fields) => write('info', scope, message, fields),
    warn: (scope, message, fields) => write('warn', scope, message, fields),
    error: (scope, message, fields) => write('error', scope, message, fields),
    list(limit = 150) {
      const size = Math.min(Math.max(limit, 1), 200)
      const rows = db.all<{
        id: number
        level: LogRecord['level']
        scope: string
        message: string
        created_at: string
      }>('SELECT id, level, scope, message, created_at FROM logs ORDER BY id DESC LIMIT ?', size)
      return rows.map((row) => ({
        id: row.id,
        level: row.level,
        scope: row.scope,
        message: row.message,
        createdAt: row.created_at,
      }))
    },
  }
}
