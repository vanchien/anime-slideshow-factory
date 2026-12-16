import { randomUUID } from 'node:crypto'
import { validateId, validateProjectDraft } from '../shared/validate'
import type { ProjectRecord, Result } from '../shared/types'
import type { AppDatabase } from './db'
import type { Logger } from './logger'

interface ProjectRow {
  id: string
  name: string
  idea: string
  status: 'draft'
  created_at: string
  updated_at: string
}

function mapProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    idea: row.idea,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export interface ProjectService {
  list(): ProjectRecord[]
  create(input: unknown): Result<ProjectRecord>
  update(input: unknown): Result<ProjectRecord>
  remove(id: unknown): Result<{ id: string }>
}

export function createProjectService(db: AppDatabase, logger: Logger): ProjectService {
  const byId = (id: string) =>
    db.get<ProjectRow>('SELECT id, name, idea, status, created_at, updated_at FROM projects WHERE id = ?', id)

  return {
    list() {
      return db
        .all<ProjectRow>(
          'SELECT id, name, idea, status, created_at, updated_at FROM projects ORDER BY updated_at DESC',
        )
        .map(mapProject)
    },
    create(input) {
      const source = asRecord(input)
      if (!source) return { ok: false, error: { code: 'validation', message: 'Dữ liệu project không hợp lệ.' } }
      const parsed = validateProjectDraft({ name: source.name, idea: source.idea ?? '' })
      if (!parsed.ok) return parsed
      const now = new Date().toISOString()
      const record: ProjectRow = {
        id: `prj_${randomUUID()}`,
        name: parsed.data.name,
        idea: parsed.data.idea,
        status: 'draft',
        created_at: now,
        updated_at: now,
      }
      db.run(
        'INSERT INTO projects (id, name, idea, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        record.id,
        record.name,
        record.idea,
        record.status,
        record.created_at,
        record.updated_at,
      )
      logger.info('projects', 'project created', { id: record.id, name: record.name })
      return { ok: true, data: mapProject(record) }
    },
    update(input) {
      const source = asRecord(input)
      if (!source) return { ok: false, error: { code: 'validation', message: 'Dữ liệu project không hợp lệ.' } }
      const id = validateId(source.id, 'Project')
      if (!id.ok) return id
      const parsed = validateProjectDraft({ name: source.name, idea: source.idea ?? '' })
      if (!parsed.ok) return parsed
      const now = new Date().toISOString()
      const result = db.run(
        'UPDATE projects SET name = ?, idea = ?, updated_at = ? WHERE id = ?',
        parsed.data.name,
        parsed.data.idea,
        now,
        id.data,
      )
      if (result.changes !== 1) {
        return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy project.' } }
      }
      const row = byId(id.data)
      if (!row) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy project.' } }
      logger.info('projects', 'project updated', { id: id.data })
      return { ok: true, data: mapProject(row) }
    },
    remove(id) {
      const parsed = validateId(id, 'Project')
      if (!parsed.ok) return parsed
      const deleted = db.transaction(() => {
        const existing = byId(parsed.data)
        if (!existing) return false
        db.run('DELETE FROM projects WHERE id = ?', parsed.data)
        return true
      })
      if (!deleted) return { ok: false, error: { code: 'not_found', message: 'Không tìm thấy project.' } }
      logger.info('projects', 'project deleted', { id: parsed.data })
      return { ok: true, data: { id: parsed.data } }
    },
  }
}

function asRecord(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  return input as Record<string, unknown>
}
